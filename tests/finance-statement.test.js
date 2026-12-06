// Orbit statement import: PDF, Excel and CSV statements are read ON THE DEVICE into rows (fixtures are FAKE, made by tests/fixtures/statements/make.py).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestApp, closeAll } from './helpers.js';
import { readStatement, parseAmount, parseDateCell, parseCsvText, kindOf } from '../apps/finance/lib/statement.js';
import { serialToDate } from '../apps/finance/lib/xlsx.js';
import { readPdf, pageLines, lineText } from '../apps/finance/lib/pdftext.js';
after(() => closeAll());

const dir = new URL('./fixtures/statements/', import.meta.url), TODAY = '2026-12-05';
const bytes = (f) => new Uint8Array(readFileSync(new URL(f, dir)));
const expected = JSON.parse(readFileSync(new URL('expected.json', dir), 'utf8'));
const read = (f) => readStatement({ name: f, bytes: bytes(f) }, { today: TODAY });
const short = (rows) => rows.map((r) => [r.date, r.type, Number(r.amount), r.description.slice(0, 14)]);
const want = expected.map((r) => [r.date, r.type, Number(r.amount), r.description.slice(0, 14)]);

test('PDF layouts: every layout reads back the same 12 transactions, with the right direction, the wrapped description joined, and the page-2 header ignored', async () => {
  for (const f of ['wallet-debit-credit.pdf', 'wallet-objstm.pdf', 'bank-debits-credits.pdf', 'money-in-out.pdf', 'signed-amount.pdf', 'truetype-naira.pdf']) {
    const r = await read(f);
    assert.deepEqual(short(r.rows), want, f); assert.deepEqual(r.skipped, [], f); assert.equal(r.source, 'pdf');
    assert.equal(r.rows[3].description, 'POS payment SHOPRITE IKEJA CITY MALL LAGOS NIGERIA REF 99812', `${f}: the wrapped line is part of the same transaction`);
    assert.ok(!r.rows.some((x) => x.uncertain), `${f}: directions are certain`);
  }
});
test('PDF: a compressed (object stream) file, an embedded font with the Naira sign, and a 2-byte Identity-H font are all readable', async () => {
  const objstm = await readPdf(bytes('wallet-objstm.pdf')); assert.equal(objstm.pageCount, 2);
  assert.match(pageLines(objstm.pages[0].items).map(lineText).join('\n'), /Salary from ACME LTD NOVEMBER\s+250,000\.00/);
  assert.match(pageLines((await readPdf(bytes('truetype-naira.pdf'))).pages[0].items).map(lineText).join('\n'), /₦2,500\.00/);
  const t0 = await read('type0-identity.pdf'); assert.deepEqual(short(t0.rows), [['2026-11-03', 'expense', 1500, 'Rice'], ['2026-11-03', 'income', 10000, 'Salary']]);
});
test('PDF: password-protected and scanned files give a clear reason, and a letter with no table returns its text instead of guesses', async () => {
  await assert.rejects(read('protected.pdf'), /password protected/);
  await assert.rejects(read('scan.pdf'), /no readable text/);
  const l = await read('letter.pdf'); assert.deepEqual(l.rows, []); assert.match(l.text, /Dear customer/);
  await assert.rejects(readStatement({ name: 'x.pdf', bytes: new TextEncoder().encode('not a pdf at all') }, { today: TODAY }), /not a PDF/);
});
test('Excel: real date cells, numbers, title rows above the header, the right sheet, text amounts with the Naira sign, signed amounts, Money in / out', async () => {
  const a = await read('debit-credit.xlsx'); assert.deepEqual(short(a.rows), want); assert.match(a.notes.join(' '), /Used the sheet "Statement"/);
  const b = await read('text-amounts.xlsx'); assert.deepEqual(short(b.rows), want);
  const c = await read('money-in-out.xlsx'); // a To/From column and a Description column are joined: who, then what
  assert.deepEqual(c.rows.map((r) => [r.date, r.type, Number(r.amount), r.description]), expected.map((r) => [r.date, r.type, Number(r.amount), `SOME PERSON – ${r.description}`]));
  assert.equal(serialToDate(45000), '2023-03-15'); assert.equal(serialToDate(61), '1900-03-01'); assert.equal(serialToDate(-5), null);
  await assert.rejects(readStatement({ name: 'old.xls', bytes: Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]) }, { today: TODAY }), /old Excel file/);
});
test('CSV: delimiters, quotes, a signed Amount column, and a statement with no sign at all is assumed to be spending and flagged', async () => {
  const csv = 'Date,Description,Amount,Balance\n03/11/2026,"Bolt, ride",-2500.00,97500\n04/11/2026,Salary,+250000,347500\n';
  const a = await readStatement({ name: 'a.csv', bytes: new TextEncoder().encode(csv) }, { today: TODAY });
  assert.deepEqual(a.rows.map((r) => [r.date, r.type, r.amount, r.description]), [['2026-11-03', 'expense', '2500.00', 'Bolt, ride'], ['2026-11-04', 'income', '250000', 'Salary']]);
  const semi = await readStatement({ name: 'b.csv', bytes: new TextEncoder().encode('Date;Narration;Debit;Credit\n2026-11-03;Rice;1500;\n2026-11-04;Gift;;2000\n') }, { today: TODAY });
  assert.deepEqual(semi.rows.map((r) => [r.type, r.amount]), [['expense', '1500'], ['income', '2000']]);
  const plain = await readStatement({ name: 'c.csv', bytes: new TextEncoder().encode('Date,Details,Amount\n2026-11-03,Rice,1500\n2026-11-04,Beans,700\n') }, { today: TODAY });
  assert.ok(plain.rows.every((r) => r.type === 'expense' && r.uncertain)); assert.match(plain.notes.join(' '), /no sign/);
  const typed = await readStatement({ name: 'd.csv', bytes: new TextEncoder().encode('Date,Details,Type,Amount\n2026-11-03,Rice,Debit,1500\n2026-11-04,Gift,Credit,700\n') }, { today: TODAY });
  assert.deepEqual(typed.rows.map((r) => r.type), ['expense', 'income']);
  assert.deepEqual(parseCsvText('a,b\n"x ""y"" z",2\n'), [['a', 'b'], ['x "y" z', '2']]);
});
test('a REAL File object from the file picker works (browsers give File its own bytes() method, which once broke the reader)', async () => {
  for (const f of ['wallet-debit-credit.pdf', 'debit-credit.xlsx']) {
    const file = new File([bytes(f)], f); // exactly what <input type="file"> hands over
    assert.equal(typeof file.bytes === 'function' || file.bytes === undefined, true);
    const r = await readStatement(file, { today: TODAY }); assert.deepEqual(short(r.rows), want, f);
  }
  const fake = { name: 'x.csv', size: 36, bytes: async () => new Uint8Array(0), arrayBuffer: async () => new TextEncoder().encode('Date,Details,Debit\n2026-11-03,Rice,1500\n').buffer };
  assert.equal((await readStatement(fake, { today: TODAY })).rows.length, 1, 'a bytes() METHOD is never mistaken for the bytes');
});
test('cells: amounts, dates (day first unless the file proves month first), and header words', () => {
  assert.deepEqual(['₦1,500.00', '(2,000.50)', '1,200.00 DR', '+300', '-45', 'NGN 10', '0.00', 'abc', ''].map((x) => parseAmount(x)?.value ?? null), ['1500.00', '2000.50', '1200.00', '300', '45', '10', '0.00', null, null]);
  assert.equal(parseAmount('(2,000.50)').neg, true); assert.equal(parseAmount('1,200.00 DR').flag, 'dr'); assert.equal(parseAmount('0.00').zero, true);
  assert.equal(parseDateCell('03/11/2026 14:22', 'dmy', TODAY), '2026-11-03'); assert.equal(parseDateCell('11/25/2026', 'mdy', TODAY), '2026-11-25'); assert.equal(parseDateCell('03-Nov-2026', 'dmy', TODAY), '2026-11-03');
  assert.equal(parseDateCell('2026-11-03T09:00:00', 'dmy', TODAY), '2026-11-03'); assert.equal(parseDateCell('Opening balance', 'dmy', TODAY), null); assert.equal(parseDateCell('2026-11-03 Transfer to Ada', 'dmy', TODAY), null, 'a date followed by words is not a date cell');
  assert.deepEqual(['Trans. Time', 'Value Date', 'Debit(₦)', 'Money out', 'Credits', 'Balance (N)', 'Narration', 'To/From', 'Amount', 'Channel', 'Transaction Reference', 'Dr/Cr'].map(kindOf), ['date', 'valueDate', 'debit', 'debit', 'credit', 'balance', 'description', 'description', 'amount', null, null, 'type']);
});
test('a month-first CSV is read as month-first once a date proves it, and a huge statement is capped with a clear note', async () => {
  const us = await readStatement({ name: 'us.csv', bytes: new TextEncoder().encode('Date,Description,Debit,Credit\n11/25/2026,Rice,100,\n11/03/2026,Beans,200,\n') }, { today: TODAY });
  assert.deepEqual(us.rows.map((r) => r.date), ['2026-11-25', '2026-11-03']);
  const many = 'Date,Description,Debit,Credit\n' + Array.from({ length: 620 }, (_, i) => `2026-11-${String((i % 28) + 1).padStart(2, '0')},Item ${i},${i + 1},`).join('\n');
  const big = await readStatement({ name: 'big.csv', bytes: new TextEncoder().encode(many) }, { today: TODAY });
  assert.equal(big.rows.length, 500); assert.equal(big.truncated, 120); assert.match(big.notes.join(' '), /Found 620 transactions\. Loaded the first 500/);
  await assert.rejects(readStatement({ name: 'huge.pdf', size: 20 * 1024 * 1024, bytes: new Uint8Array(0) }, { today: TODAY }), /too big/);
});

// ---- end to end: a statement through the real server ----
test('a PDF statement goes through the real bulk endpoint: duplicates against what you already saved are skipped, the balance ends up exactly as the statement says', async () => {
  const t = await startTestApp({}, { providers: { fake: { id: 'fake', async chat() { return { content: 'x', toolCalls: [], usage: null }; } } } });
  const admin = await t.login('admin@example.com', 'correct-horse-battery'); await t.request('POST', '/api/apps/finance/install', { cookie: admin.cookie });
  const su = await t.request('POST', '/api/apps/finance/pin/setup', { cookie: admin.cookie, body: { pin: '482915', confirm: '482915' } }), jar = `${admin.cookie}; ${su.headers.get('set-cookie').split(';')[0]}`;
  const call = (m, p, b) => t.request(m, `/api/apps/finance${p}`, { cookie: jar, body: b });
  const acct = (await call('POST', '/accounts', { name: 'OPay', openingBalance: '100,000' })).json.account;
  const rows = (await read('wallet-debit-credit.pdf')).rows.map((r) => ({ date: r.date, type: r.type, amount: r.amount, description: r.description }));
  await call('POST', '/transactions', { ...rows[0], accountId: acct.id, idempotencyKey: 'stmt-seed-0001' }); // one of them is already saved
  const pre = (await call('POST', '/transactions/bulk', { rows, accountId: acct.id, dryRun: true })).json;
  assert.equal(pre.valid, 12); assert.equal(pre.duplicates, 1); assert.equal(pre.rows[0].duplicate, 'existing');
  const go = (await call('POST', '/transactions/bulk', { rows: rows.slice(1), accountId: acct.id, batchId: 'stmt-batch-0001', confirm: true, source: 'statement' })).json;
  assert.equal(go.created, 11);
  const list = (await call('GET', '/transactions?limit=50')).json; assert.equal(list.total, 12); assert.equal(list.items.filter((x) => x.source === 'statement').length, 11);
  const end = 100000_00 + (250000 + 15000 + 4500) * 100 - (2500 + 1000 + 18400.5 + 3200 + 9800 + 5000 + 20000 + 2000 + 4400) * 100;
  assert.equal((await call('GET', `/accounts/${acct.id}`)).json.account.balanceMinor, end);
  assert.equal((await call('POST', '/transactions/bulk', { rows, accountId: acct.id, dryRun: true, source: 'hack' })).status, 400, 'only known sources are accepted');
});
