// Orbit Set Asides: the deterministic maths (ledger.js) and the real API (PIN gate, ownership, spending through txn.js, auto-dissolve).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, closeAll } from './helpers.js';
import { setAsideState, setAsideSpendMinor, spendIndex, accountAvailability } from '../apps/finance/server/ledger.js';
after(() => closeAll());

const B = '/api/apps/finance', PIN = '482915';
const fake = { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } };
const key = (() => { let i = 0; return () => `sa-key-${Date.now()}-${++i}`; })();

async function setup() {
  const t = await startTestApp({}, { providers: { fake } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery');
  assert.equal((await t.request('POST', `${B}/install`, { cookie: admin.cookie })).status, 200);
  const unlocked = async (login) => {
    const su = await t.request('POST', `${B}/pin/setup`, { cookie: login.cookie, body: { pin: PIN, confirm: PIN } }); assert.equal(su.status, 201, su.text);
    let jar = `${login.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
    return async (method, path, body) => { const r = await t.request(method, B + path, { cookie: jar, body }); const sc = r.headers.get('set-cookie'); if (sc?.startsWith('orbit_unlock=') && !sc.includes('Max-Age=0')) jar = `${login.cookie}; ${sc.split(';')[0]}`; return r; };
  };
  const call = await unlocked(admin);
  const mk = async (name, openingBalance, extra = {}) => (await call('POST', '/accounts', { name, openingBalance, ...extra })).json.account;
  const cats = (await call('GET', '/categories')).json.categories, cat = (n) => cats.find((c) => c.name === n).id;
  const spend = (accountId, amount, setAsideId, extra = {}) => call('POST', '/transactions', { type: 'expense', amount, accountId, setAsideId, categoryId: cat('Groceries'), idempotencyKey: key(), ...extra });
  const sa = async (parentAccountId, name, amount, extra = {}) => { const r = await call('POST', '/set-asides', { parentAccountId, name, amount, ...extra }); assert.equal(r.status, 201, r.text); return r.json.setAside; };
  return { t, admin, call, mk, cat, spend, sa };
}

// ---------------------------------------------------------------------------------------------------- pure maths
const T = (o) => ({ id: `t${Math.random()}`, status: 'posted', currency: 'NGN', localDate: '2026-10-05', ...o });

test('set aside maths: remaining = earmarked - spent, and only outgoing tagged money counts', () => {
  const sa = { id: 's1', parentAccountId: 'a1', amountMinor: 100000, status: 'active', includeInBalance: false, events: [{ kind: 'top_up', amountMinor: 20000 }, { kind: 'release', amountMinor: 5000 }] };
  const txns = [
    T({ type: 'expense', accountId: 'a1', amountMinor: 30000, setAsideId: 's1' }),
    T({ type: 'transfer', accountId: 'a1', toAccountId: 'a2', amountMinor: 10000, feeMinor: 500, setAsideId: 's1' }), // the fee comes out of the earmark too
    T({ type: 'adjustment', accountId: 'a1', direction: 'decrease', amountMinor: 1000, setAsideId: 's1' }),
    T({ type: 'adjustment', accountId: 'a1', direction: 'increase', amountMinor: 9999, setAsideId: 's1' }), // money in never counts
    T({ type: 'income', accountId: 'a1', amountMinor: 7777, setAsideId: 's1' }),
    T({ type: 'expense', accountId: 'a1', amountMinor: 4000, setAsideId: 's1', status: 'voided' }), // voided: ignored
    T({ type: 'expense', accountId: 'a1', amountMinor: 8000 }), // not tagged: not this Set Aside's business
  ];
  const s = setAsideState(sa, txns);
  assert.deepEqual([s.earmarkedMinor, s.spentMinor, s.remainingMinor, s.toppedUpMinor, s.releasedMinor], [115000, 41500, 73500, 20000, 5000]);
  assert.equal(setAsideState(sa, spendIndex(txns)).remainingMinor, 73500); // the one-pass index gives the same answer
  assert.equal(setAsideSpendMinor(T({ type: 'refund', setAsideId: 's1', amountMinor: 5 })), 0);
});

test('set aside maths: the per-Set-Aside toggle decides whether its remainder counts toward the available balance', () => {
  const mk = (id, amountMinor, includeInBalance, status = 'active') => ({ id, parentAccountId: 'a1', amountMinor, includeInBalance, status, events: [] });
  const sas = [mk('locked', 50000, false), mk('counted', 30000, true), mk('gone', 99999, false, 'dissolved'), { ...mk('other', 11111, false), parentAccountId: 'a2' }];
  const none = new Map();
  assert.deepEqual(accountAvailability(200000, 'a1', sas, none), { balanceMinor: 200000, setAsideMinor: 50000, countedMinor: 30000, setAsideCount: 2, availableMinor: 150000 });
  // flip the toggles: the figures swap sides, the ledger balance never changes
  const flipped = sas.map((x) => (x.id === 'locked' ? { ...x, includeInBalance: true } : x.id === 'counted' ? { ...x, includeInBalance: false } : x));
  assert.deepEqual(accountAvailability(200000, 'a1', flipped, none), { balanceMinor: 200000, setAsideMinor: 30000, countedMinor: 50000, setAsideCount: 2, availableMinor: 170000 });
  // spending 20,000 out of the locked one lowers the balance and the lock together, so what you can spend freely does not move
  const idx = new Map([['locked', 20000]]);
  const after = accountAvailability(180000, 'a1', sas, idx);
  assert.equal(after.setAsideMinor, 30000); assert.equal(after.availableMinor, 150000);
  // a corrupted (negative) remainder can never ADD to what is available
  assert.equal(accountAvailability(1000, 'a1', [mk('x', 100, false)], new Map([['x', 500]])).availableMinor, 1000);
});

// ---------------------------------------------------------------------------------------------------- the real API
test('set asides: creation checks the parent, currency, amount and how much is really free', async () => {
  const { t, admin, call, mk, sa } = await setup();
  const opay = await mk('OPay', '100,000');
  const usd = await mk('Dollar', '500', { currency: 'USD' });
  const rent = await sa(opay.id, 'Rent', '40,000', { purpose: 'December rent', includeInBalance: false });
  assert.equal(rent.parentAccountId, opay.id); assert.equal(rent.currency, 'NGN'); assert.equal(rent.status, 'active');
  assert.deepEqual([rent.amountMinor, rent.earmarkedMinor, rent.remainingMinor, rent.includeInBalance], [4000000, 4000000, 4000000, false]);
  assert.equal(rent.parentName, 'OPay');

  const bad = async (body, status, code) => { const r = await call('POST', '/set-asides', body); assert.equal(r.status, status, `${code}: ${r.text}`); assert.equal(r.json.error?.code ?? r.json.code, code); };
  await bad({ parentAccountId: opay.id, name: 'Zero', amount: '0' }, 400, 'invalid_amount');
  await bad({ parentAccountId: opay.id, name: 'Neg', amount: '-5' }, 400, 'invalid_amount');
  await bad({ parentAccountId: opay.id, name: 'Wrong money', amount: '10', currency: 'USD' }, 400, 'currency_mismatch');
  await bad({ parentAccountId: opay.id, name: 'rent', amount: '10' }, 409, 'duplicate_name');
  await bad({ parentAccountId: opay.id, name: 'Too much', amount: '60,000.01' }, 409, 'set_aside_exceeds_balance'); // 100,000 - 40,000 already set aside
  await bad({ parentAccountId: 'acc_nope', name: 'x', amount: '10' }, 404, 'not_found');
  await bad({ parentAccountId: opay.id, name: '', amount: '10' }, 400, 'validation_error');
  assert.equal((await call('POST', '/set-asides', { parentAccountId: opay.id, name: 'ok', amount: '60,000' })).status, 201); // exactly what is free is fine
  assert.equal((await call('POST', '/set-asides', { parentAccountId: opay.id, name: 'x', amount: '1', surprise: true })).status, 400); // unknown fields refused

  // another user can neither see it nor use it as a parent: it behaves like a missing record
  await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email: 'eve@example.com', displayName: 'Eve', password: 'a-decent-password', roleId: 'resident' } });
  const users = t.app.services.storage.collection('users'), eve0 = (await users.find({ where: { email: 'eve@example.com' } }))[0]; await users.update(eve0.id, { grants: ['finance.access', 'finance.export', 'finance.ai'] });
  const eveLogin = await t.login('eve@example.com', 'a-decent-password');
  const su = await t.request('POST', `${B}/pin/setup`, { cookie: eveLogin.cookie, body: { pin: PIN, confirm: PIN } }); const eveJar = `${eveLogin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
  const eve = (m, p, b) => t.request(m, B + p, { cookie: eveJar, body: b });
  assert.equal((await eve('GET', `/set-asides/${rent.id}`)).status, 404);
  assert.equal((await eve('PATCH', `/set-asides/${rent.id}`, { name: 'mine now' })).status, 404);
  assert.equal((await eve('POST', `/set-asides/${rent.id}/release`, {})).status, 404);
  assert.equal((await eve('POST', '/set-asides', { parentAccountId: opay.id, name: 'sneaky', amount: '1' })).status, 404);
  assert.deepEqual((await eve('GET', '/set-asides?all=true')).json.setAsides, []);
});

test('set asides: every route needs the PIN unlock, and the labels for the phone carry names only', async () => {
  const { t, admin, call, mk, sa } = await setup();
  const a = await mk('OPay', '50,000'), s1 = await sa(a.id, 'Emergency', '10,000');
  const labels = (await call('GET', '/set-asides/labels')).json.labels;
  assert.deepEqual(labels, [{ id: s1.id, name: 'Emergency', parentAccountId: a.id, parentName: 'OPay' }]);
  assert.doesNotMatch(JSON.stringify(labels), /amount|remaining|balance|earmark/i); // the Android popup must never be handed a balance
  await t.request('POST', `${B}/lock`, { cookie: admin.cookie });
  for (const [m, p, body] of [['GET', '/set-asides'], ['GET', '/set-asides/labels'], ['GET', `/set-asides/${s1.id}`], ['POST', '/set-asides', {}], ['PATCH', `/set-asides/${s1.id}`, {}], ['POST', `/set-asides/${s1.id}/top-up`, {}], ['POST', `/set-asides/${s1.id}/release`, {}]]) {
    const r = await t.request(m, B + p, { cookie: admin.cookie, body }); assert.equal(r.status, 423, `${m} ${p}`); assert.doesNotMatch(r.text, /Emergency|amountMinor/);
  }
});

test('set asides: the toggle moves money between "available" and "set aside" on accounts and the dashboard, never the ledger balance', async () => {
  const { call, mk, sa } = await setup();
  const a = await mk('OPay', '100,000'), s1 = await sa(a.id, 'Rent', '30,000', { includeInBalance: false }), s2 = await sa(a.id, 'Fun', '10,000', { includeInBalance: true });
  const acct = async () => (await call('GET', '/accounts')).json.accounts.find((x) => x.id === a.id);
  let x = await acct();
  assert.deepEqual([x.balanceMinor, x.setAsideMinor, x.countedMinor, x.availableMinor, x.setAsideCount], [10000000, 3000000, 1000000, 7000000, 2]);
  let d = (await call('GET', '/dashboard')).json;
  assert.equal(d.totalBalances.NGN, 10000000); assert.equal(d.availableBalances.NGN, 7000000); assert.deepEqual(d.setAsideTotals.NGN, { lockedMinor: 3000000, countedMinor: 1000000, count: 2 });
  assert.deepEqual(d.setAsides.map((y) => y.name).sort(), ['Fun', 'Rent']); assert.ok(d.setAsides.every((y) => y.remainingMinor > 0));

  assert.equal((await call('PATCH', `/set-asides/${s1.id}`, { includeInBalance: true })).json.setAside.includeInBalance, true);
  assert.equal((await call('PATCH', `/set-asides/${s2.id}`, { includeInBalance: false })).json.setAside.includeInBalance, false);
  x = await acct(); assert.deepEqual([x.balanceMinor, x.setAsideMinor, x.countedMinor, x.availableMinor], [10000000, 1000000, 3000000, 9000000]);
  d = (await call('GET', '/dashboard')).json; assert.equal(d.availableBalances.NGN, 9000000); assert.equal(d.totalBalances.NGN, 10000000);
  assert.equal((await call('PATCH', `/set-asides/${s1.id}`, { includeInBalance: 'yes' })).status, 400);
  assert.equal((await call('GET', `/accounts/${a.id}`)).json.account.availableMinor, 9000000);
});

test('set asides: spending goes through txn.js, keeps parent and Set Aside in step, and can never overdraw', async () => {
  const { call, mk, sa, spend, cat } = await setup();
  const a = await mk('OPay', '100,000'), b = await mk('Cash', '0'), other = await mk('PalmPay', '5,000');
  const rent = await sa(a.id, 'Rent', '40,000');
  const st = async () => (await call('GET', `/set-asides/${rent.id}`)).json.setAside;

  const r1 = await spend(a.id, '15,000', rent.id); assert.equal(r1.status, 201, r1.text); assert.equal(r1.json.transaction.setAsideId, rent.id);
  assert.deepEqual([(await st()).spentMinor, (await st()).remainingMinor], [1500000, 2500000]);
  assert.equal((await call('GET', `/accounts/${a.id}`)).json.account.balanceMinor, 8500000); // the cash really left the parent
  assert.equal((await call('GET', `/accounts/${a.id}`)).json.account.availableMinor, 8500000 - 2500000);

  // the same key replays without spending twice
  const body = { type: 'expense', amount: '1,000', accountId: a.id, setAsideId: rent.id, categoryId: cat('Groceries'), idempotencyKey: 'sa-replay-0001' };
  assert.equal((await call('POST', '/transactions', body)).status, 201); assert.equal((await call('POST', '/transactions', body)).json.replayed, true);
  assert.equal((await st()).remainingMinor, 2400000);
  // ... and the same key with a different Set Aside is a different transaction, so it is refused
  assert.equal((await call('POST', '/transactions', { ...body, setAsideId: undefined })).status, 422);

  const err = async (r, status, code) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error?.code ?? r.json.code, code); };
  await err(await spend(a.id, '24,000.01', rent.id), 409, 'set_aside_exceeded');   // one kobo more than is left
  await err(await spend(other.id, '10', rent.id), 400, 'set_aside_account');        // it belongs to OPay
  await err(await spend(a.id, '10', 'sa_nope'), 400, 'unknown_set_aside');
  await err(await call('POST', '/transactions', { type: 'income', amount: '10', accountId: a.id, setAsideId: rent.id, idempotencyKey: key() }), 400, 'set_aside_type');
  await err(await call('POST', '/transactions', { type: 'adjustment', direction: 'increase', amount: '10', accountId: a.id, setAsideId: rent.id, idempotencyKey: key() }), 400, 'set_aside_type');
  assert.equal((await st()).remainingMinor, 2400000); // none of the refusals left anything behind

  // an outgoing transfer spends it too, fee included
  const tr = await call('POST', '/transactions', { type: 'transfer', amount: '4,000', fee: '50', accountId: a.id, toAccountId: b.id, setAsideId: rent.id, idempotencyKey: key() });
  assert.equal(tr.status, 201, tr.text); assert.equal((await st()).remainingMinor, 2400000 - 400000 - 5000);
  assert.equal((await call('GET', `/accounts/${b.id}`)).json.account.balanceMinor, 400000);
  // a decrease adjustment too
  assert.equal((await call('POST', '/transactions', { type: 'adjustment', direction: 'decrease', amount: '1,000', accountId: a.id, setAsideId: rent.id, idempotencyKey: key() })).status, 201);
  const d = (await call('GET', `/set-asides/${rent.id}`)).json; assert.equal(d.transactions.length, 4); assert.equal(d.setAside.remainingMinor, 2400000 - 400000 - 5000 - 100000);

  // editing: the old amount is not counted twice, and an edit that would overdraw is refused
  const first = r1.json.transaction;
  assert.equal((await call('PATCH', `/transactions/${first.id}`, { amount: '16,000', expectedVersion: first.version })).status, 200);
  assert.equal((await st()).remainingMinor, 2400000 - 400000 - 5000 - 100000 - 100000);
  await err(await call('PATCH', `/transactions/${first.id}`, { amount: '60,000', expectedVersion: first.version + 1 }), 409, 'set_aside_exceeded');
});

test('set asides: reaching zero dissolves it in the same step, with an audit entry and all history kept; a void wakes it again', async () => {
  const { t, call, mk, sa, spend } = await setup();
  const a = await mk('OPay', '50,000'), gift = await sa(a.id, 'Gift', '5,000');
  const first = (await spend(a.id, '3,000', gift.id)).json.transaction;
  assert.equal((await call('GET', `/set-asides/${gift.id}`)).json.setAside.status, 'active');
  const last = (await spend(a.id, '2,000', gift.id)).json.transaction;

  let d = (await call('GET', `/set-asides/${gift.id}`)).json;
  assert.equal(d.setAside.status, 'dissolved'); assert.equal(d.setAside.dissolvedReason, 'depleted'); assert.match(d.setAside.dissolvedAt, /^\d{4}-\d\d-\d\dT/); assert.equal(d.setAside.remainingMinor, 0);
  assert.equal(d.transactions.length, 2); // history is preserved
  assert.equal((await call('GET', '/set-asides')).json.setAsides.length, 0); // gone from the active list...
  assert.equal((await call('GET', '/set-asides?all=true')).json.setAsides.length, 1); // ...but never deleted
  assert.deepEqual((await call('GET', '/set-asides/labels')).json.labels, []); // and no longer offered to the phone
  const trail = await t.app.services.storage.collection('finance_audit').find({ where: { entityId: gift.id }, limit: 50 });
  const dissolve = trail.find((x) => x.action === 'set_aside.dissolve'); assert.ok(dissolve); assert.equal(dissolve.source, 'auto'); assert.deepEqual(dissolve.changes.reason, [null, 'depleted']);

  // a dissolved Set Aside takes no more spending, edits or top-ups
  assert.equal((await spend(a.id, '1', gift.id)).status, 400);
  assert.equal((await call('PATCH', `/set-asides/${gift.id}`, { name: 'x' })).status, 409);
  assert.equal((await call('POST', `/set-asides/${gift.id}/top-up`, { amount: '10' })).status, 409);

  // voiding the spend that emptied it gives the money back and wakes it up, in the same step
  assert.equal((await call('POST', `/transactions/${last.id}/void`, { confirm: true, expectedVersion: last.version })).status, 200);
  d = (await call('GET', `/set-asides/${gift.id}`)).json; assert.equal(d.setAside.status, 'active'); assert.equal(d.setAside.dissolvedAt, null); assert.equal(d.setAside.remainingMinor, 200000);
  assert.ok((await t.app.services.storage.collection('finance_audit').find({ where: { entityId: gift.id }, limit: 50 })).some((x) => x.action === 'set_aside.reactivate'));
  assert.equal((await call('GET', '/set-asides/labels')).json.labels.length, 1);

  // spending it down again dissolves it again; editing a spend smaller wakes it up too
  const again = (await spend(a.id, '2,000', gift.id)).json.transaction; assert.equal((await call('GET', `/set-asides/${gift.id}`)).json.setAside.status, 'dissolved');
  assert.equal((await call('PATCH', `/transactions/${again.id}`, { amount: '1,500', expectedVersion: again.version })).status, 200);
  assert.equal((await call('GET', `/set-asides/${gift.id}`)).json.setAside.status, 'active');
  void first;
});

test('set asides: top up and release; releasing all dissolves it for good and a later void does not undo that', async () => {
  const { call, mk, sa, spend } = await setup();
  const a = await mk('OPay', '20,000'), s = await sa(a.id, 'Trip', '5,000');
  assert.equal((await call('POST', `/set-asides/${s.id}/top-up`, { amount: '3,000' })).json.setAside.remainingMinor, 800000);
  assert.equal((await call('POST', `/set-asides/${s.id}/top-up`, { amount: '99,000' })).status, 409); // not that much is free
  assert.equal((await call('POST', `/set-asides/${s.id}/release`, { amount: '1,000' })).json.setAside.remainingMinor, 700000);
  assert.equal((await call('POST', `/set-asides/${s.id}/release`, { amount: '9,000' })).status, 409);
  const spent = (await spend(a.id, '2,000', s.id)).json.transaction;
  const rel = (await call('POST', `/set-asides/${s.id}/release`, {})).json.setAside; // everything that is left
  assert.equal(rel.status, 'dissolved'); assert.equal(rel.dissolvedReason, 'released'); assert.equal(rel.remainingMinor, 0);
  assert.equal((await call('GET', `/accounts/${a.id}`)).json.account.availableMinor, 2000000 - 200000); // released money is free again; no cash moved
  await call('POST', `/transactions/${spent.id}/void`, { confirm: true, expectedVersion: spent.version });
  assert.equal((await call('GET', `/set-asides/${s.id}`)).json.setAside.status, 'dissolved'); // you released it yourself: a void must not reverse that
});

test('set asides: a Set Aside can be spent from in Add many, the preview refuses an overdraw, and accounts with active Set Asides cannot be closed', async () => {
  const { call, mk, sa, cat } = await setup();
  const a = await mk('OPay', '30,000'), s = await sa(a.id, 'Bills', '5,000'), today = (await call('GET', '/meta')).json.today;
  const rows = (...amts) => amts.map((amount, i) => ({ date: today, type: 'expense', amount, description: `Bill ${i}`, accountId: a.id, setAsideId: s.id, categoryId: cat('Groceries') }));
  const preview = (await call('POST', '/transactions/bulk', { rows: rows('3,000', '2,500'), dryRun: true })).json;
  assert.equal(preview.valid, 1); assert.equal(preview.invalid, 1); assert.match(preview.rows[1].errors[0], /more than is left/); // 3,000 then 2,500 is 5,500 > 5,000
  assert.equal((await call('POST', '/transactions/bulk', { rows: rows('3,000', '2,500'), batchId: 'batch-aaaa-0001', confirm: true })).status, 400); // all or nothing
  assert.equal((await call('GET', `/set-asides/${s.id}`)).json.setAside.remainingMinor, 500000);
  const ok = await call('POST', '/transactions/bulk', { rows: rows('3,000', '2,000'), batchId: 'batch-aaaa-0002', confirm: true }); assert.equal(ok.status, 200, ok.text);
  assert.equal((await call('GET', `/set-asides/${s.id}`)).json.setAside.status, 'dissolved'); // the batch emptied it

  const live = await sa(a.id, 'Still here', '1,000');
  assert.equal((await call('POST', `/accounts/${a.id}/archive`)).json.error?.code ?? (await call('POST', `/accounts/${a.id}/archive`)).json.code, 'has_set_asides');
  assert.equal((await call('POST', `/accounts/${a.id}/dissolve`, {})).status, 409);
  await call('POST', `/set-asides/${live.id}/release`, {});
  assert.equal((await call('POST', `/accounts/${a.id}/archive`)).status, 200);
});

test('set asides: backup and restore carry them, and an older backup without any still restores', async () => {
  const { call, mk, sa, t } = await setup();
  const a = await mk('OPay', '20,000'), s = await sa(a.id, 'Rent', '4,000', { purpose: 'Dec' });
  const backup = (await call('GET', '/export/backup')).json;
  assert.equal(backup.collections.setAsides.length, 1); assert.equal(backup.collections.setAsides[0].ownerId, undefined); assert.ok('loanLimits' in backup.collections);
  assert.equal(backup.collections.setAsides[0].id, s.id);
  const dry = (await call('POST', '/restore', { backup, dryRun: true })).json; assert.deepEqual(dry.plan.setAsides, { add: 0, skip: 1 }); // already there: never overwritten
  const old = structuredClone(backup); delete old.collections.setAsides; delete old.collections.loanLimits;
  assert.equal((await call('POST', '/restore', { backup: old, dryRun: true })).status, 200);
  // a fresh user restoring the backup gets the Set Aside back (ids are scoped to the first owner, so a second user is refused: nothing crosses users)
  await t.app.services.storage.collection('finance_set_asides').delete(s.id);
  const live = (await call('POST', '/restore', { backup, confirm: true })).json; assert.equal(live.applied, true);
  assert.equal((await call('GET', `/set-asides/${s.id}`)).json.setAside.name, 'Rent');
});
