// Renders every Orbit screen against the REAL API using a tiny fake DOM, to catch runtime errors (undefined variables, bad API shapes).
// It is not a browser test: layout, taps and styling are not checked.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { startTestApp, closeAll } from './helpers.js';
// Browser code imports '/shared/...'; map that onto the repository folder for this test only.
const root = new URL('..', import.meta.url).href;
register(`data:text/javascript,export async function resolve(s,c,n){return s.startsWith('/shared/')?n(${JSON.stringify(root)}+s.slice(1),c):n(s,c)}`);
after(() => closeAll());

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.style = { setProperty() {} }; this.listeners = {}; this.className = ''; this.hidden = false; this.value = ''; this.nodeType = 1; this.textContent_ = ''; this.classList = { add() {}, remove() {}, contains() { return false; }, toggle() {} }; }
  get textContent() { return this.textContent_ + this.children.map((c) => c.textContent ?? '').join(''); } set textContent(v) { this.textContent_ = String(v); this.children = []; }
  // like the real app (shared/ui.js): arrays are flattened and null / false children are dropped
  append(...k) { for (const c of k.flat(Infinity)) if (c != null && c !== false) this.children.push(c); } replaceChildren(...k) { this.children = k.flat(Infinity).filter((c) => c != null && c !== false); this.textContent_ = ''; } remove() {} focus() {} click() {} showModal() {} close() {} scrollTo() {}
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; } addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  querySelector() { return null; } querySelectorAll() { return []; } closest() { return null; } get firstChild() { return this.children[0]; } get lastChild() { return this.children[this.children.length - 1]; }
  set innerHTML(v) { this.children = []; } get id() { return this.attrs.id; } set id(v) { this.attrs.id = v; }
}
const text = (e) => (e == null ? '' : e.nodeType === 3 ? e.data : e.textContent);
globalThis.document = { createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), createTextNode: (d) => ({ nodeType: 3, data: String(d), get textContent() { return this.data; } }), body: new El('body'), documentElement: new El('html'), addEventListener() {}, getElementById: () => new El('div'), querySelector: () => null, querySelectorAll: () => [], hidden: false };
Object.assign(globalThis, { window: globalThis, location: { hash: '', pathname: '/apps/finance/' }, history: { replaceState() {} }, addEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false }), URL: Object.assign(URL, { createObjectURL: () => 'blob:x' }) });
globalThis.MutationObserver ??= class { observe() {} disconnect() {} }; // shared/native.js watches the page for the splash screen and page transitions
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, userAgent: 'x', platform: 'x', maxTouchPoints: 0 }, configurable: true });
Object.defineProperty(globalThis, 'crypto', { value: globalThis.crypto, configurable: true });

test('every Orbit screen renders against the real API without runtime errors', async () => {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } });
  const jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`, realFetch = fetch;
  const api = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  globalThis.fetch = async (url, init = {}) => realFetch(String(url).startsWith('/') ? `http://127.0.0.1:${t.app.server.address().port}${url}` : url, { ...init, headers: { ...(init.headers || {}), Cookie: jar } });
  const a = (await api('POST', '/accounts', { name: 'OPay', openingBalance: '10,000' })).json.account, b = (await api('POST', '/accounts', { name: 'PalmPay' })).json.account;
  const cat = (await api('GET', '/categories')).json.categories.find((c) => c.name === 'Groceries').id;
  await api('POST', '/transactions', { type: 'expense', amount: '1,000', accountId: a.id, categoryId: cat, description: 'Rice', idempotencyKey: 'ui-key-0001' });
  await api('POST', '/transactions', { type: 'transfer', amount: '500', accountId: a.id, toAccountId: b.id, idempotencyKey: 'ui-key-0002' });
  await api('POST', '/budgets', { categoryId: cat, period: 'monthly', amount: '5,000' }); await api('POST', '/goals', { name: 'Laptop', target: '100,000' });
  await api('POST', '/debts', { direction: 'lent', counterparty: 'Ada', amount: '2,000', accountId: a.id, idempotencyKey: 'ui-debt-0001' });
  const { loadBase } = await import('../apps/finance/lib/forms.js'); const { setCurrencies } = await import('../apps/finance/lib/fmt.js'); const S = await loadBase(); setCurrencies(S.meta.currencies);
  const shown = []; const frame = (page, ...content) => shown.push([page, content.flat(5).map(text).join(' ')]); const goto = () => {}; const state = { me: { user: { displayName: 'Admin', email: 'a@x' }, permissions: [] }, session: { idleMinutes: 5, lockWhenHiddenSec: 0 } };
  const run = async (mod, extra = {}) => { shown.length = 0; await (await import(`../apps/finance/views/${mod}.js`)).render({ frame, goto, state, rest: [], ...extra }); assert.equal(shown.length, 1, mod); return shown[0][1]; };
  assert.match(await run('home'), /Total balance[\s\S]*₦7,000\.00/); assert.match(await run('home'), /Rice|Recent/);
  assert.match(await run('activity'), /Activity/); assert.match(await run('accounts'), /OPay[\s\S]*PalmPay/); assert.match(await run('categories'), /Groceries/);
  for (const tab of ['budgets', 'debts', 'goals', 'bills', 'networth']) { await run('plan', { rest: [tab] }); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); }
  assert.match(await run('reports'), /Reports/); assert.match(await run('settings', { page: 'settings' }), /Settings/); assert.match(await run('settings', { page: 'more' }), /Accounts/);
  await run('accounts', { rest: [a.id] });
  globalThis.fetch = realFetch;
});

test('Add many: Home offers a catch-up, and the sheet reads pasted lines, checks them live and saves them all (fake DOM, real API)', async () => {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } });
  const jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`, realFetch = fetch;
  const api = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  globalThis.fetch = async (url, init = {}) => realFetch(String(url).startsWith('/') ? `http://127.0.0.1:${t.app.server.address().port}${url}` : url, { ...init, headers: { ...(init.headers || {}), Cookie: jar } });
  try {
    const acct = (await api('POST', '/accounts', { name: 'OPay', openingBalance: '10,000' })).json.account, today = (await api('GET', '/meta')).json.today;
    const ago = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
    for (const n of [40, 1]) await api('POST', '/transactions', { type: 'expense', amount: '500', accountId: acct.id, date: ago(n), description: 'Seed', idempotencyKey: `ui-bulk-seed-${n}` });
    (await import('../apps/finance/lib/api.js')).clearCache(); // the app keeps GET answers for 30s; this test seeded data behind its back
    const { loadBase } = await import('../apps/finance/lib/forms.js'); const { setCurrencies } = await import('../apps/finance/lib/fmt.js'); const S = await loadBase(); setCurrencies(S.meta.currencies);
    const shown = []; await (await import('../apps/finance/views/home.js')).render({ frame: (page, ...c) => shown.push(c.flat(6).map(text).join(' ')), goto() {}, state: {} });
    assert.match(shown[0], /Catch up[\s\S]*Nothing recorded[\s\S]*Add missing transactions/);

    const walk = (el, fn) => { fn(el); for (const c of el.children || []) if (c && c.nodeType === 1) walk(c, fn); }; // (the real app drops null children in shared/ui.js; this fake DOM keeps them)
    const find = (root, pred) => { let hit = null; walk(root, (e) => { if (!hit && pred(e)) hit = e; }); return hit; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const { bulkSheet } = await import('../apps/finance/views/bulk.js'); let done = 0;
    const dlg = bulkSheet({ from: ago(38), to: ago(2), onDone: () => { done++; } });
    const ta = find(dlg, (e) => e.tag === 'textarea'), read = find(dlg, (e) => e.tag === 'button' && e.textContent === 'Read lines');
    ta.value = 'Bolt 2500\n+Gift 10000\nShoprite groceries 4,000\nShoprite groceries 2,500\nnothing here'; read.listeners.click[0]();
    await wait(900); // the live check waits a moment after the last change, then asks the server
    const sum = find(dlg, (e) => e.className === 'bulk-sum').textContent; assert.match(sum, /4 rows ready/); assert.match(sum, /out/); assert.match(sum, /in/);
    assert.ok(find(dlg, (e) => e.tag === 'details' && /1 line had no amount/.test(e.textContent)), 'the line with no amount is reported');
    assert.ok(find(dlg, (e) => e.tag === 'button' && /^Save 4 transactions$/.test(e.textContent)), 'Save unlocks once every row checks out');
    // categorise one Shoprite row: the other, alike one is offered the same category (a different shop would not be)
    const cats = (await api('GET', '/categories')).json.categories, groceries = cats.find((c) => c.name === 'Groceries');
    const sels = []; walk(dlg, (e) => { if (e.tag === 'select' && e.attrs['aria-label'] === 'Category') sels.push(e); });
    sels[2].value = groceries.id; sels[2].listeners.change[0]();
    assert.match(dlg.textContent, /for 1 similar row\?/, 'offers the category for the alike row'); assert.equal((dlg.textContent.match(/similar row/g) || []).length, 1);
    assert.ok(!find(dlg, (e) => e.tag === 'button' && /^Save 4 transactions$/.test(e.textContent)), 'Save waits for a fresh check after every change');
    await wait(900);
    const save = find(dlg, (e) => e.tag === 'button' && /^Save 4 transactions$/.test(e.textContent)); assert.ok(save, 'Save unlocks again after the new check');
    await save.listeners.click[0](); await wait(200);
    assert.equal(done, 1); assert.equal((await api('GET', '/transactions')).json.total, 6);
  } finally { globalThis.fetch = realFetch; }
});

test('Add many: choosing a statement file fills the sheet with its rows, and one category choice is offered to similar rows (fake DOM, real API)', async () => {
  const { readFileSync } = await import('node:fs');
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } });
  const jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`, realFetch = fetch;
  const api = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  globalThis.fetch = async (url, init = {}) => realFetch(String(url).startsWith('/') ? `http://127.0.0.1:${t.app.server.address().port}${url}` : url, { ...init, headers: { ...(init.headers || {}), Cookie: jar } });
  try {
    await api('POST', '/accounts', { name: 'OPay', openingBalance: '100,000' });
    (await import('../apps/finance/lib/api.js')).clearCache();
    const { loadBase } = await import('../apps/finance/lib/forms.js'); const { setCurrencies } = await import('../apps/finance/lib/fmt.js'); const S = await loadBase(); setCurrencies(S.meta.currencies);
    const walk = (el, fn) => { fn(el); for (const c of el.children || []) if (c && c.nodeType === 1) walk(c, fn); };
    const find = (root, pred) => { let hit = null; walk(root, (e) => { if (!hit && pred(e)) hit = e; }); return hit; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const fixture = new URL('./fixtures/statements/wallet-debit-credit.pdf', import.meta.url), bytes = readFileSync(fixture);
    const { bulkSheet } = await import('../apps/finance/views/bulk.js'); let done = 0;
    const dlg = bulkSheet({ onDone: () => { done++; } });
    const file = find(dlg, (e) => e.tag === 'input' && e.attrs.type === 'file');
    file.files = [{ name: 'statement.pdf', size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }];
    await file.listeners.change[0]();
    await wait(900);
    assert.match(find(dlg, (e) => e.className === 'bulk-sum').textContent, /12 rows ready/);
    assert.ok(find(dlg, (e) => e.tag === 'p' && /Read 2 pages/.test(e.textContent)), 'tells you what it read');
    // "Transfer to ADA OBI" and "Transfer to MUM" are different people: categorising one must not be offered for the other
    const selects = []; walk(dlg, (e) => { if (e.tag === 'select' && e.attrs['aria-label'] === 'Category') selects.push(e); });
    assert.equal(selects.length, 12, 'one category choice per transaction');
    const food = (await api('GET', '/categories')).json.categories.find((c) => c.name === 'Groceries'); selects[0].value = food.id; selects[0].listeners.change[0]();
    assert.doesNotMatch(dlg.textContent, /similar row/, 'a different payee is not alike');
    await wait(900); // changing a category triggers a fresh check; Save waits for it
    const save = find(dlg, (e) => e.tag === 'button' && /^Save 12 transactions$/.test(e.textContent)); assert.ok(save);
    await save.listeners.click[0](); await wait(250);
    const saved = (await api('GET', '/transactions?limit=50')).json; assert.equal(saved.total, 12); assert.ok(saved.items.every((x) => x.source === 'statement'));
    assert.equal((await api('GET', `/accounts`)).json.accounts[0].balanceMinor, 100000_00 + (250000 + 15000 + 4500) * 100 - (2500 + 1000 + 18400.5 + 3200 + 9800 + 5000 + 20000 + 2000 + 4400) * 100, 'balance matches the statement');
    assert.equal(done, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('Bank alerts (Android app): Home offers them, the sheet turns them into rows with the right accounts and ONE transfer, and only handled alerts are forgotten (fake DOM and fake Android bridge, real API)', async () => {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } });
  const jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`, realFetch = fetch;
  const api = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  globalThis.fetch = async (url, init = {}) => realFetch(String(url).startsWith('/') ? `http://127.0.0.1:${t.app.server.address().port}${url}` : url, { ...init, headers: { ...(init.headers || {}), Cookie: jar } });
  const T = Date.now() - 3 * 864e5, dropped = []; let enabled = false;
  const store = [
    { id: 'a', app: 'OPay', title: 'Incoming Transfer Successful', text: 'PROSPER UGBEDEOJO UFARUNA has sent you ₦100.00.  Get up to 6% bonus on OPay Airtime.', ts: T + 40_000 },
    { id: 'b', app: 'PalmPay', title: 'Transfer Successful', text: 'Your transfer of NGN 100.00 to PROSPER UGBE-DEOJO UFARUNA(OPay) has been confirmed by the beneficiary bank.', ts: T },
    { id: 'c', app: 'Moniepoint', title: 'Debit alert', text: 'Your account 596****531 was debited NGN400.00 for TRANSFER TO POS Transfer-AWOSANYA MERCY FOLUKE Moniepoint MFB *****86341/TRF|2MPT9b1qw|2129165390181867520. View in your Personal Banking app', ts: T + 3_600_000 },
    { id: 'd', app: 'Moniepoint', title: "Congratulations, you've been rewarded", text: "Dear Gideon, you've received ₦10 in your rewards wallet", ts: T + 5_000_000 },
    { id: 'e', app: 'Pinterest', title: 'Still searching?', text: 'Explore ideas ₦1', ts: T },
  ];
  globalThis.UniverseNative = {
    captureStatus: () => JSON.stringify({ supported: true, enabled, count: store.length, watch: ['opay', 'palmpay', 'moniepoint', 'momo'] }),
    captureList: () => JSON.stringify(store), captureWatch() {}, captureOpen() {}, captureClear() { store.length = 0; },
    captureDrop: (ids) => { for (const id of JSON.parse(ids)) { dropped.push(id); const i = store.findIndex((x) => x.id === id); if (i >= 0) store.splice(i, 1); } },
  };
  try {
    const palm = (await api('POST', '/accounts', { name: 'PalmPay', openingBalance: '10,000' })).json.account, opay = (await api('POST', '/accounts', { name: 'OPay', openingBalance: '0' })).json.account, biz = (await api('POST', '/accounts', { name: 'Business', openingBalance: '5,000' })).json.account;
    (await import('../apps/finance/lib/api.js')).clearCache();
    const { loadBase } = await import('../apps/finance/lib/forms.js'); const { setCurrencies } = await import('../apps/finance/lib/fmt.js'); const S = await loadBase(); setCurrencies(S.meta.currencies);
    const walk = (el, fn) => { fn(el); for (const c of el.children || []) if (c && c.nodeType === 1) walk(c, fn); };
    const find = (root, pred) => { let hit = null; walk(root, (e) => { if (!hit && pred(e)) hit = e; }); return hit; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const home = async () => { const shown = []; await (await import('../apps/finance/views/home.js')).render({ frame: (page, ...c) => shown.push(c.flat(6).map(text).join(' ')), goto() {}, state: {} }); return shown[0]; };

    assert.match(await home(), /Track from your alerts/, 'switched off: invites you to set it up');
    const setupDlg = (await import('../apps/finance/views/capture.js')).captureSheet({}); assert.match(setupDlg.textContent, /Notification access is OFF[\s\S]*Allow restricted settings/);
    enabled = true; assert.match((await import('../apps/finance/views/capture.js')).captureSheet({}).textContent, /Notification access is ON[\s\S]*3 alerts waiting/);
    assert.match(await home(), /3 detected from your alerts/);

    const { bulkSheet } = await import('../apps/finance/views/bulk.js'); let done = 0;
    const dlg = bulkSheet({ notices: true, onDone: () => { done++; } }); await wait(900);
    assert.match(dlg.textContent, /1 alert to check[\s\S]*reward or a promotion/);
    assert.match(find(dlg, (e) => e.className === 'bulk-sum' && /ready|to fix/.test(e.textContent)).textContent, /1 to fix/, 'the Moniepoint alert has no account called Moniepoint, so it is not put in a default one');
    assert.ok(!find(dlg, (e) => e.tag === 'button' && /^Save \d/.test(e.textContent)), 'Save stays off until every row has an account');
    const acctSel = find(dlg, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'Account'); acctSel.value = biz.id; acctSel.listeners.change[0](); await wait(900);
    const sum = find(dlg, (e) => e.className === 'bulk-sum' && /ready/.test(e.textContent)).textContent; assert.match(sum, /2 rows ready/); assert.match(sum, /1 transfer/);
    assert.ok(find(dlg, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'From account') && find(dlg, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'To account'), 'the PalmPay and OPay alerts are one transfer with a from and a to');
    await find(dlg, (e) => e.tag === 'button' && /^Save 2 transactions$/.test(e.textContent)).listeners.click[0](); await wait(300);

    const list = (await api('GET', '/transactions?limit=50')).json; assert.equal(list.total, 2); assert.deepEqual(list.items.map((x) => x.type).sort(), ['expense', 'transfer']);
    assert.equal((await api('GET', `/accounts/${palm.id}`)).json.account.balanceMinor, 9900_00); assert.equal((await api('GET', `/accounts/${opay.id}`)).json.account.balanceMinor, 100_00); assert.equal((await api('GET', `/accounts/${biz.id}`)).json.account.balanceMinor, 4600_00);
    assert.deepEqual(dropped.sort(), ['a', 'b', 'c', 'e'], 'handled and unrelated alerts are forgotten; the unchecked reward stays'); assert.deepEqual(store.map((x) => x.id), ['d']); assert.equal(done, 1);
    (await import('../apps/finance/lib/api.js')).clearCache(); assert.match(await home(), /1 detected from your alerts/);
  } finally { globalThis.fetch = realFetch; delete globalThis.UniverseNative; }
});


test('Set Asides, the monthly loan limit, Pulsar sync and the alert popup settings render with real data (fake DOM, real API, fake Android bridge)', async () => {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'hello', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } });
  const jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`, realFetch = fetch;
  const api = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  globalThis.fetch = async (url, init = {}) => realFetch(String(url).startsWith('/') ? `http://127.0.0.1:${t.app.server.address().port}${url}` : url, { ...init, headers: { ...(init.headers || {}), Cookie: jar } });
  (await import('../apps/finance/lib/api.js')).clearCache(); // Orbit keeps GET answers for 30 seconds per tab: forget what the previous test's server said
  const sent = {};
  globalThis.UniverseNative = {
    captureStatus: () => JSON.stringify({ supported: true, enabled: true, count: 0, watch: ['opay'] }), captureList: () => '[]', captureWatch() {}, captureOpen() {}, captureDrop() {}, captureClear() {},
    overlayStatus: () => JSON.stringify({ supported: true, permission: false, enabled: true, delay: 20, unit: 's', snoozeMinutes: 30, pending: 0 }), overlayPending: () => '[]', overlayClear() {}, overlayConfig() {}, overlayOpenSettings() {},
    overlaySetAsides: (j) => { sent.labels = JSON.parse(j); },
  };
  try {
    const wallet = (await api('POST', '/accounts', { name: 'OPay', openingBalance: '100,000' })).json.account;
    await api('POST', '/set-asides', { parentAccountId: wallet.id, name: 'Rent', amount: '30,000', includeInBalance: false });
    await api('POST', '/set-asides', { parentAccountId: wallet.id, name: 'Fun', amount: '5,000', includeInBalance: true });
    await api('POST', '/loan-limit/calculate', { useAi: false });
    const { loadBase } = await import('../apps/finance/lib/forms.js'); const { setCurrencies } = await import('../apps/finance/lib/fmt.js'); const S = await loadBase(); setCurrencies(S.meta.currencies);
    // Orbit is unlocked, so the phone is given Set Aside NAMES only
    assert.deepEqual(sent.labels.map((x) => x.name).sort(), ['Fun', 'Rent']); assert.ok(sent.labels.every((x) => Object.keys(x).sort().join() === 'id,name,parentAccountId,parentName')); assert.doesNotMatch(JSON.stringify(sent.labels), /30000|5000|amount|remaining/i);
    assert.equal(S.setAsides.length, 2);
    const shown = []; const frame = (page, ...content) => shown.push([page, content.flat(5).map(text).join(' ')]); const goto = () => {};
    const state = { me: { user: { displayName: 'Admin', email: 'a@x' }, permissions: [] }, session: { idleMinutes: 5, hardMinutes: 60 }, unlocked: true };
    const run = async (mod, extra = {}) => { shown.length = 0; await (await import(`../apps/finance/views/${mod}.js`)).render({ frame, goto, state, rest: [], ...extra }); assert.equal(shown.length, 1, mod); return shown[0][1]; };
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

    const home = await run('home');
    assert.match(home, /Total balance[\s\S]*₦100,000\.00/); assert.match(home, /Available ₦70,000\.00/); assert.match(home, /Set aside ₦30,000\.00/); // only Rent is locked (₦100,000 - ₦30,000); Fun counts as available
    assert.doesNotMatch(home, /\[object Object\]/); assert.match(home, /Set Asides[\s\S]*Rent[\s\S]*locked away[\s\S]*Fun[\s\S]*counts in available/); assert.match(home, /Monthly loan limit/);
    const accounts = await run('accounts'); assert.match(accounts, /Available ₦70,000\.00 · Set aside ₦30,000\.00/); assert.doesNotMatch(accounts, /\[object Object\]/);
    const detail = await run('accounts', { rest: [wallet.id] });
    assert.match(detail, /Set Asides/); assert.match(detail, /Rent/); assert.match(detail, /₦30,000\.00/); assert.match(detail, /Counts in available balance/); assert.match(detail, /Top up/); assert.match(detail, /Release/); assert.match(detail, /Available ₦70,000\.00/);

    // the Plan tabs fill in after they load, so read the page again once they have
    let planContent = null; await (await import('../apps/finance/views/plan.js')).render({ frame: (page, ...content) => { planContent = content; }, goto, state, rest: ['debts'] }); await settle();
    const debts = planContent.flat(5).map(text).join(' ');
    assert.match(debts, /Monthly loan limit/); assert.match(debts, /Can still borrow this month/); assert.match(debts, /Room left in total owed/); assert.match(debts, /Standard formula/); assert.match(debts, /Recalculate/); assert.doesNotMatch(debts, /\[object Object\]/);

    // settings: the popup panel only exists inside the Android app, and says plainly that Android has not allowed it yet
    const settings = await run('settings', { page: 'settings' }); await settle();
    assert.match(settings, /Alert popup/); assert.match(settings, /Display over other apps: not allowed/); assert.match(settings, /Open Android settings/); assert.match(settings, /Remind me later/); assert.match(settings, /Seconds/); assert.match(settings, /Minutes/);
    assert.match(settings, /Pulsar Library Auto-Sync/); assert.match(settings, /not installed or is turned off/); // Pulsar is not installed yet: a clear message, nothing broken
    const inst = await t.request('POST', '/api/apps/pulsar/install', { cookie: admin.cookie }); assert.equal(inst.status, 200, inst.text);
    assert.equal((await api('GET', '/pulsar-sync')).json.pulsar.available, true); (await import('../apps/finance/lib/api.js')).clearCache(); // Pulsar was installed outside Orbit, so drop Orbit's 30 second GET memory
    const withPulsar = await run('settings', { page: 'settings' }); await settle();
    assert.match(withPulsar, /Sync automatically/); assert.match(withPulsar, /Create an Orbit library/); assert.match(withPulsar, /Monthly statements/); assert.match(withPulsar, /Financial updates/); assert.match(withPulsar, /Sync now/); assert.match(withPulsar, /Not synced yet/);
    delete globalThis.UniverseNative;
    assert.doesNotMatch(await run('settings', { page: 'settings' }), /Alert popup/); // in a browser there is no popup to set
    assert.match(await run('reports'), /Reports/);
  } finally { delete globalThis.UniverseNative; globalThis.fetch = realFetch; }
});
