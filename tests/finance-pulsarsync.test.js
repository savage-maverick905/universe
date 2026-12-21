// Orbit -> Pulsar Library auto-sync: linking, opt-in, PIN gating, idempotent re-sync (no duplicates), and a graceful no-op when Pulsar is unavailable.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, closeAll } from './helpers.js';
import { buildStatement, buildSnapshot, statementMarkdown, snapshotMarkdown, markdownToBlocks, monthName, lastCompletedMonth } from '../apps/finance/server/statements.js';
after(() => closeAll());

const B = '/api/apps/finance', PU = '/api/apps/pulsar', PIN = '482915';
const key = (() => { let i = 0; return () => `ps-key-${Date.now()}-${++i}`; })();
const fake = { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } };

async function setup({ pulsar = true } = {}) {
  const t = await startTestApp({}, { providers: { fake } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery');
  assert.equal((await t.request('POST', `${B}/install`, { cookie: admin.cookie })).status, 200);
  if (pulsar) assert.equal((await t.request('POST', `${PU}/install`, { cookie: admin.cookie })).status, 200);
  const unlocked = async (login) => {
    const su = await t.request('POST', `${B}/pin/setup`, { cookie: login.cookie, body: { pin: PIN, confirm: PIN } }); assert.equal(su.status, 201, su.text);
    let jar = `${login.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
    const call = async (method, path, body) => { const r = await t.request(method, B + path, { cookie: jar, body }); const sc = r.headers.get('set-cookie'); if (sc?.startsWith('orbit_unlock=') && !sc.includes('Max-Age=0')) jar = `${login.cookie}; ${sc.split(';')[0]}`; return r; };
    return { call, pulsar: (m, p, b) => t.request(m, PU + p, { cookie: jar, body: b }) };
  };
  const me = await unlocked(admin), { call } = me;
  const today = (await call('GET', '/meta')).json.today;
  const wallet = (await call('POST', '/accounts', { name: 'OPay', openingBalance: '200,000' })).json.account;
  const cats = (await call('GET', '/categories')).json.categories, cat = (n) => cats.find((c) => c.name === n).id;
  const prev = lastCompletedMonth(today);
  const tx = (type, amount, date, name) => call('POST', '/transactions', { type, amount, accountId: wallet.id, categoryId: cat(name), date, description: name, idempotencyKey: key() });
  assert.equal((await tx('income', '300,000', `${prev}-05`, 'Salary')).status, 201);
  assert.equal((await tx('expense', '40,000', `${prev}-08`, 'Groceries')).status, 201);
  const sa = (await call('POST', '/set-asides', { parentAccountId: wallet.id, name: 'Rent <b>fund</b>', amount: '50,000' })).json.setAside;
  await call('POST', '/budgets', { categoryId: cat('Groceries'), period: 'monthly', amount: '60,000' });
  return { t, admin, unlocked, ...me, wallet, today, prev, month: today.slice(0, 7), cat, tx, sa };
}
const counts = async (t) => { const c = (n) => t.app.services.storage.collection(n).find({ limit: 1000 }); return { books: (await c('pulsar_books')).length, nodes: (await c('pulsar_nodes')).length, libraries: (await c('pulsar_libraries')).length, shelves: (await c('pulsar_shelves')).length }; };

// ---------------------------------------------------------------------------------------------------- pure
test('statements: Markdown is built from computed figures and turns into safe Pulsar blocks', () => {
  assert.equal(monthName('2027-01'), 'January 2027'); assert.equal(lastCompletedMonth('2027-01-03'), '2026-12'); assert.equal(lastCompletedMonth('2026-03-31'), '2026-02');
  const r = { kind: 'statement', month: '2026-11', currency: 'NGN', range: { from: '2026-11-01', to: '2026-11-30' }, incomeMinor: 30000000, spentMinor: 4000000, netMinor: 26000000, refundsMinor: 0, spentTotalMinor: 4000000,
    top: [{ name: 'Groceries | Food', totalMinor: 4000000 }], accounts: [{ name: 'OPay', currency: 'NGN', balanceMinor: 12345600 }] };
  const md = statementMarkdown(r);
  assert.match(md, /## Summary/); assert.match(md, /\| Income \| ₦300,000\.00 \|/); assert.match(md, /\| Groceries \/ Food \| ₦40,000\.00 \| 100% \|/); assert.match(md, /\| OPay \| ₦123,456\.00 \|/); // a | inside a name cannot break the table
  let n = 0; const blocks = markdownToBlocks(md + '\n- item **bold** <script>alert(1)</script>\n', (p) => `${p}${++n}`);
  assert.deepEqual(blocks.map((b) => b.type).filter((x, i, a) => a.indexOf(x) === i).sort(), ['callout', 'h2', 'table', 'ul']);
  const table = blocks.find((b) => b.type === 'table'); assert.equal(table.header, true); assert.deepEqual(table.rows[0], ['', 'Amount']); assert.equal(table.rows[1][0], 'Income');
  const ul = blocks.find((b) => b.type === 'ul'); assert.equal(ul.html, 'item <b>bold</b> &lt;script&gt;alert(1)&lt;/script&gt;'); // nothing typed in Orbit can become markup
  assert.equal(new Set(blocks.map((b) => b.id)).size, blocks.length);
  assert.equal(statementMarkdown({ ...r, top: [], accounts: [] }).includes('Nothing was spent'), true);
});

// ---------------------------------------------------------------------------------------------------- the real API
test('sync is opt-in: off by default, writes nothing, and every route needs the PIN', async () => {
  const { t, admin, call } = await setup();
  const st = (await call('GET', '/pulsar-sync')).json;
  assert.equal(st.config.enabled, false); assert.equal(st.config.lastStatus, 'never'); assert.equal(st.pulsar.available, true); assert.deepEqual(st.libraries, []);
  assert.equal((await call('POST', '/pulsar-sync/auto', {})).json.status, 'disabled'); // "after unlock" does nothing until it is turned on
  assert.deepEqual(await counts(t), { books: 0, nodes: 0, libraries: 0, shelves: 0 });
  assert.equal((await call('PUT', '/pulsar-sync/config', { enabled: true })).status, 400); // nothing to sync into yet
  assert.equal((await call('POST', '/pulsar-sync/run', {})).json.status, 'not_configured'); // a manual run needs a library too
  assert.equal((await call('PUT', '/pulsar-sync/config', { enabled: 'yes' })).status, 400);
  assert.equal((await call('PUT', '/pulsar-sync/config', { libraryId: 'lib_nope' })).status, 400);

  await t.request('POST', `${B}/lock`, { cookie: admin.cookie });
  for (const [m, p, body] of [['GET', '/pulsar-sync'], ['PUT', '/pulsar-sync/config', { enabled: true }], ['POST', '/pulsar-sync/library', {}], ['POST', '/pulsar-sync/run', {}], ['POST', '/pulsar-sync/auto', {}]]) {
    const r = await t.request(m, B + p, { cookie: admin.cookie, body }); assert.equal(r.status, 423, `${m} ${p}`);
  }
  assert.deepEqual(await counts(t), { books: 0, nodes: 0, libraries: 0, shelves: 0 }); // a locked Orbit cannot make anything happen in Pulsar
});

test('linking: one click makes a dedicated library already linked to Orbit, which Pulsar then lists for the finance app', async () => {
  const { call, pulsar, t } = await setup();
  const r = await call('POST', '/pulsar-sync/library', { name: 'My Orbit' }); assert.equal(r.status, 201, r.text);
  assert.equal(r.json.library.name, 'My Orbit'); assert.ok(r.json.config.libraryId); assert.ok(r.json.config.statementShelfId); assert.ok(r.json.config.snapshotShelfId); assert.equal(r.json.config.enabled, false); // creating a library does not switch sync on
  const linked = (await pulsar('GET', '/library/linked?app=finance')).json.libraries; assert.equal(linked.length, 1); assert.equal(linked[0].name, 'My Orbit'); assert.equal(linked[0].shelfCount, 2);
  const lib = (await t.app.services.storage.collection('pulsar_libraries').find({ limit: 5 }))[0]; assert.deepEqual(lib.linkedApps.map((x) => x.appId), ['finance']);
  const sh = (await call('GET', '/pulsar-sync')).json; assert.deepEqual(sh.libraries[0].shelves.map((x) => x.name), ['Monthly Statements', 'Financial Updates']); assert.equal(sh.libraries[0].linked, true);
  // choose an existing Pulsar library instead
  const other = (await pulsar('POST', '/libraries', { name: 'Personal', shelves: ['Finance notes'] })).json.library, shelves = (await pulsar('GET', '/library/state')).json.shelves.filter((x) => x.libraryId === other.id);
  const c = await call('PUT', '/pulsar-sync/config', { libraryId: other.id, statementShelfId: shelves[0].id, snapshotShelfId: shelves[0].id }); assert.equal(c.status, 200, c.text); assert.equal(c.json.config.libraryId, other.id);
  assert.equal((await call('PUT', '/pulsar-sync/config', { statementShelfId: r.json.config.statementShelfId })).status, 400); // a shelf from a different library is refused
});

test('sync now writes a statement and an update, formatted as Markdown pages, and a re-run changes nothing', async () => {
  const { t, call, pulsar, prev, month, sa } = await setup();
  const lib = (await call('POST', '/pulsar-sync/library', {})).json;
  const first = await call('POST', '/pulsar-sync/run', {}); assert.equal(first.status, 200, first.text);
  assert.equal(first.json.status, 'ok'); assert.deepEqual(first.json.items.map((i) => i.action).sort(), ['created', 'created']);
  assert.deepEqual(await counts(t), { books: 2, nodes: 2, libraries: 1, shelves: 2 });
  const owner = (await t.app.services.storage.collection('users').find({ where: { email: 'admin@example.com' } }))[0].id;
  const bks = await t.app.services.storage.collection('pulsar_books').find({ limit: 10 });
  assert.deepEqual(bks.map((b) => b.syncKey).sort(), [`orbit:${owner}:snapshot:${month}`, `orbit:${owner}:statement:${prev}`]);
  const stBook = bks.find((b) => b.syncKey.includes(':statement:')), upBook = bks.find((b) => b.syncKey.includes(':snapshot:'));
  assert.equal(stBook.shelfId, lib.config.statementShelfId); assert.equal(upBook.shelfId, lib.config.snapshotShelfId); assert.equal(stBook.libraryId, lib.config.libraryId);
  assert.equal(stBook.title, `Orbit statement: ${monthName(prev)}`);

  // the pages are real Pulsar pages the person can open, with tables and headings
  const stNode = (await pulsar('GET', `/nodes/${stBook.nodeId}`)).json.node, upNode = (await pulsar('GET', `/nodes/${upBook.nodeId}`)).json.node;
  assert.equal(stNode.kind, 'page'); assert.ok(stNode.blocks.some((b) => b.type === 'table')); assert.ok(stNode.blocks.some((b) => b.type === 'h2'));
  assert.match(stNode.plain, /Income/); assert.match(stNode.plain, /₦300,000\.00/); assert.match(stNode.plain, /Food & Dining/); assert.match(stNode.plain, /₦40,000\.00/); assert.match(stNode.plain, /OPay/);
  assert.match(upNode.plain, /Set Asides/); assert.match(upNode.plain, /₦50,000\.00/); assert.match(upNode.plain, /Budgets/); assert.match(upNode.plain, /No loan limit has been set/);
  assert.ok(!JSON.stringify(upNode.blocks).includes('<b>fund')); assert.match(JSON.stringify(upNode.blocks), /Rent &lt;b&gt;fund&lt;\/b&gt;/); // the Set Aside's name stays text
  void sa;

  // run it again and again: same books, same pages, nothing rewritten
  const before = { st: stNode.rev, up: upNode.rev };
  for (let i = 0; i < 3; i++) { const r = await call('POST', '/pulsar-sync/run', {}); assert.equal(r.json.status, 'unchanged'); assert.deepEqual(r.json.items.map((x) => x.action), ['unchanged', 'unchanged']); }
  assert.deepEqual(await counts(t), { books: 2, nodes: 2, libraries: 1, shelves: 2 });
  assert.equal((await pulsar('GET', `/nodes/${upBook.nodeId}`)).json.node.rev, before.up);
  assert.equal((await call('GET', '/pulsar-sync')).json.config.lastStatus, 'unchanged'); assert.match((await call('GET', '/pulsar-sync')).json.config.lastSyncedAt, /^\d{4}-/);

  // new activity: only the live update changes, and it is rewritten IN PLACE (same book, same page, next revision)
  await call('POST', '/transactions', { type: 'expense', amount: '1,000', accountId: (await call('GET', '/accounts')).json.accounts[0].id, date: (await call('GET', '/meta')).json.today, description: 'Snack', idempotencyKey: key() });
  await call('POST', '/loan-limit/calculate', { useAi: false });
  const again = await call('POST', '/pulsar-sync/run', {}); assert.equal(again.json.status, 'ok'); assert.deepEqual(again.json.items.map((x) => x.action).sort(), ['unchanged', 'updated']);
  assert.deepEqual(await counts(t), { books: 2, nodes: 2, libraries: 1, shelves: 2 });
  const upAfter = (await pulsar('GET', `/nodes/${upBook.nodeId}`)).json.node; assert.equal(upAfter.rev, before.up + 1); assert.match(upAfter.plain, /Monthly loan limit/); assert.match(upAfter.plain, /Headroom/); assert.match(upAfter.plain, /Status:/);
  assert.equal((await pulsar('GET', `/nodes/${stBook.nodeId}`)).json.node.rev, before.st);
});

test('automatic sync: runs after unlock only when turned on, picks what is selected, and looks at most every few minutes', async () => {
  const { t, call } = await setup();
  await call('POST', '/pulsar-sync/library', {});
  assert.equal((await call('PUT', '/pulsar-sync/config', { enabled: true, snapshots: false })).json.config.enabled, true);
  const a = await call('POST', '/pulsar-sync/auto', {}); assert.equal(a.json.status, 'ok'); assert.equal(a.json.items.length, 1); assert.match(a.json.items[0].key, /:statement:/); // only statements were selected
  assert.deepEqual(await counts(t), { books: 1, nodes: 1, libraries: 1, shelves: 2 });
  assert.equal((await call('POST', '/pulsar-sync/auto', {})).json.status, 'throttled'); // opening Orbit again right away does not re-check
  assert.equal((await call('POST', '/pulsar-sync/auto', { reason: 'export' })).json.status, 'unchanged'); // exporting a statement always checks
  await call('PUT', '/pulsar-sync/config', { snapshots: true, statements: false });
  assert.equal((await call('POST', '/pulsar-sync/auto', { reason: 'export' })).json.items.length, 1);
  assert.deepEqual(await counts(t), { books: 2, nodes: 2, libraries: 1, shelves: 2 });
  await call('PUT', '/pulsar-sync/config', { statements: false, snapshots: false });
  assert.equal((await call('POST', '/pulsar-sync/run', {})).json.status, 'not_configured'); // nothing selected: nothing happens
  const audit = await t.app.services.storage.collection('finance_audit').find({ where: { entityType: 'settings' }, limit: 50 }); assert.ok(audit.some((x) => x.action === 'pulsar_sync.config'));
});

test('a page you trash or a book you delete stays gone on automatic runs; Sync now with force brings it back once', async () => {
  const { t, call, pulsar } = await setup();
  await call('POST', '/pulsar-sync/library', {}); await call('PUT', '/pulsar-sync/config', { enabled: true });
  await call('POST', '/pulsar-sync/run', {});
  const bks = await t.app.services.storage.collection('pulsar_books').find({ limit: 10 }), st = bks.find((b) => b.syncKey.includes(':statement:')), up = bks.find((b) => b.syncKey.includes(':snapshot:'));
  assert.equal((await pulsar('POST', `/nodes/${st.nodeId}/trash`)).status, 200); // you trashed last month's statement page
  assert.equal((await pulsar('DELETE', `/books/${up.id}`)).status, 200); // and removed the update book
  const r = await call('POST', '/pulsar-sync/run', {}); assert.deepEqual(r.json.items.map((x) => `${x.action}:${x.reason}`).sort(), ['skipped:removed', 'skipped:trashed']);
  assert.equal((await call('POST', '/pulsar-sync/auto', { reason: 'export' })).json.items.every((x) => x.action === 'skipped'), true);
  assert.equal((await t.app.services.storage.collection('pulsar_books').find({ limit: 10 })).filter((b) => b.syncKey).length, 1); // nothing was resurrected
  const forced = await call('POST', '/pulsar-sync/run', { force: true }); assert.deepEqual(forced.json.items.map((x) => x.action).sort(), ['created', 'updated']);
  assert.equal((await pulsar('GET', `/nodes/${st.nodeId}`)).json.node.trashedAt, null); // restored, rewritten, still one book each
  const keys = (await t.app.services.storage.collection('pulsar_books').find({ limit: 10 })).map((b) => b.syncKey).filter(Boolean); assert.equal(new Set(keys).size, keys.length); assert.equal(keys.length, 2);
});

test('when Pulsar is not installed or the person may not write to it, sync is a clear no-op and nothing is created', async () => {
  const none = await setup({ pulsar: false });
  const st = (await none.call('GET', '/pulsar-sync')).json; assert.equal(st.pulsar.available, false); assert.equal(st.pulsar.reason, 'unavailable'); assert.match(st.pulsar.message, /not installed or is turned off/); assert.deepEqual(st.libraries, []);
  for (const [m, p, body] of [['POST', '/pulsar-sync/run', {}], ['POST', '/pulsar-sync/auto', {}]]) { const r = await none.call(m, p, body); assert.equal(r.status, 200); assert.ok(['unavailable', 'disabled'].includes(r.json.status)); }
  assert.equal((await none.call('POST', '/pulsar-sync/run', {})).json.status, 'unavailable');
  assert.equal((await none.call('POST', '/pulsar-sync/library', {})).status, 409);
  assert.equal((await none.call('PUT', '/pulsar-sync/config', { libraryId: 'lib_x' })).status, 409);
  assert.equal((await none.call('GET', '/pulsar-sync')).json.config.lastStatus, 'unavailable');
  assert.deepEqual(await counts(none.t), { books: 0, nodes: 0, libraries: 0, shelves: 0 });

  // installed, but then switched off
  const off = await setup(); await off.call('POST', '/pulsar-sync/library', {}); await off.call('PUT', '/pulsar-sync/config', { enabled: true });
  assert.equal((await off.t.request('POST', `${PU}/disable`, { cookie: off.admin.cookie })).status, 200);
  const r = await off.call('POST', '/pulsar-sync/auto', { reason: 'export' }); assert.equal(r.status, 200); assert.equal(r.json.status, 'unavailable');
  assert.deepEqual(await counts(off.t), { books: 0, nodes: 0, libraries: 1, shelves: 2 });

  // installed, but this person has no Pulsar write permission
  const w = await setup(); await w.call('POST', '/pulsar-sync/library', {});
  await w.t.request('POST', '/api/users', { cookie: w.admin.cookie, body: { email: 'reader@example.com', displayName: 'Reader', password: 'a-decent-password', roleId: 'guest' } });
  const users = w.t.app.services.storage.collection('users'), u = (await users.find({ where: { email: 'reader@example.com' } }))[0]; await users.update(u.id, { grants: ['finance.access', 'pulsar.page.read'] });
  const reader = await w.unlocked(await w.t.login('reader@example.com', 'a-decent-password'));
  const rr = await reader.call('GET', '/pulsar-sync'); assert.equal(rr.json.pulsar.available, false); assert.equal(rr.json.pulsar.reason, 'forbidden');
  const run = await reader.call('POST', '/pulsar-sync/run', {}); assert.equal(run.json.status, 'forbidden'); assert.deepEqual(await counts(w.t), { books: 0, nodes: 0, libraries: 1, shelves: 2 });
});

test('sync only reads your own library: another person\'s library or shelf cannot be chosen, and their books are never touched', async () => {
  const { t, admin, call, pulsar, unlocked } = await setup();
  const mine = (await call('POST', '/pulsar-sync/library', {})).json.config;
  await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email: 'eve@example.com', displayName: 'Eve', password: 'a-decent-password', roleId: 'resident' } });
  const users = t.app.services.storage.collection('users'), u = (await users.find({ where: { email: 'eve@example.com' } }))[0]; await users.update(u.id, { grants: ['finance.access', 'finance.export', 'finance.ai'] });
  const eve = await unlocked(await t.login('eve@example.com', 'a-decent-password'));
  const evesLib = (await eve.pulsar('POST', '/libraries', { name: 'Eve private' })).json.library;
  assert.equal((await call('PUT', '/pulsar-sync/config', { libraryId: evesLib.id })).status, 400);
  assert.equal((await eve.call('PUT', '/pulsar-sync/config', { libraryId: mine.libraryId })).status, 400);
  assert.deepEqual((await eve.call('GET', '/pulsar-sync')).json.libraries.map((l) => l.name), ['Eve private']);
  void pulsar;
});
