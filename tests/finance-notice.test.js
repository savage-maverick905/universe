// Orbit notification tracking: reading captured OPay / PalmPay / Moniepoint alerts into drafts. The wording below is from real alerts
// (account details blanked); the parser is plain text so it runs here and can be fixed without rebuilding the Android app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNotice, draftsFrom, pairTransfers, accountForApp, appOf } from '../apps/finance/lib/notice.js';

const OPAY = { title: 'Incoming Transfer Successful', text: 'PROSPER UGBEDEOJO UFARUNA has sent you ₦100.00.  Get up to 6% bonus on OPay Airtime.' };
const PALM = { title: 'Transfer Successful', text: 'Your transfer of NGN 100.00 to PROSPER UGBE-DEOJO UFARUNA(OPay) has been confirmed by the beneficiary bank. Kindly note the actual credited time is subject to the bank.' };
const MONIE = { title: 'Debit alert', text: 'Your account 596****531 was debited NGN400.00 for TRANSFER TO POS Transfer-AWOSANYA MERCY FOLUKE Moniepoint MFB *****86341/TRF|2MPT9b1qw|2129165390181867520. View in your Personal Banking app' };

test('the three real alerts are read correctly: direction, amount, who, reference, and the ad on the end of the OPay one is ignored', () => {
  assert.deepEqual(parseNotice(OPAY), { kind: 'txn', type: 'income', amount: '100.00', description: 'From PROSPER UGBEDEOJO UFARUNA', counterparty: 'PROSPER UGBEDEOJO UFARUNA', ref: null, accountHint: null });
  assert.deepEqual(parseNotice(PALM), { kind: 'txn', type: 'expense', amount: '100.00', description: 'To PROSPER UGBE-DEOJO UFARUNA (OPay)', counterparty: 'PROSPER UGBE-DEOJO UFARUNA', ref: null, accountHint: null });
  assert.deepEqual(parseNotice(MONIE), { kind: 'txn', type: 'expense', amount: '400.00', description: 'TRANSFER TO POS Transfer-AWOSANYA MERCY FOLUKE Moniepoint MFB', counterparty: '', ref: '2MPT9b1qw', accountHint: '596****531' });
});
test('similar alerts: credit alerts, "you have received/sent", amounts with commas and no decimals', () => {
  const c = parseNotice({ title: 'Credit alert', text: 'Your account 596****531 was credited NGN25,000.50 for TRANSFER FROM ADA OBI GTBank *****1234/TRF|9XYZ12|99887766554433. View in your Personal Banking app' });
  assert.deepEqual([c.kind, c.type, c.amount, c.description, c.ref], ['txn', 'income', '25000.50', 'TRANSFER FROM ADA OBI GTBank', '9XYZ12']);
  assert.deepEqual(['type', 'amount', 'description'].map((k) => parseNotice({ title: 'Money received', text: "You've received ₦5,000 from CHIDI OKAFOR." })[k]), ['income', '5000.00', 'From CHIDI OKAFOR']);
  assert.deepEqual(['type', 'amount', 'description'].map((k) => parseNotice({ title: 'Sent', text: 'You have sent ₦1,200 to BOLT RIDES.' })[k]), ['expense', '1200.00', 'To BOLT RIDES']);
  assert.deepEqual(['type', 'description'].map((k) => parseNotice({ title: 'Airtime purchase successful', text: 'Airtime purchase of ₦500 for 08031234567 was successful.' })[k]), ['expense', 'Airtime purchase of ₦500 for 08031234567 was successful']);
});
test('rewards, ads, failures and reversals are never saved as money automatically', () => {
  const reward = parseNotice({ title: "Congratulations, you've been rewarded", text: "Dear Gideon, you've received ₦10 in your rewards wallet" });
  assert.equal(reward.kind, 'check'); assert.match(reward.reason, /reward or a promotion/); assert.equal(reward.amount, '10.00');
  assert.equal(parseNotice({ title: 'Your card has entered its comeback', text: 'Temu, Shein, AliExpress, Canva, Meta, Udemy' }).kind, 'ignore');
  assert.equal(parseNotice({ title: 'Transfer failed', text: 'Your transfer of ₦500 to ADA failed. Insufficient funds.' }).kind, 'ignore');
  const rev = parseNotice({ title: 'Reversal', text: 'Your transfer of ₦500.00 was reversed to your wallet.' }); assert.equal(rev.kind, 'check'); assert.match(rev.reason, /reversal/i);
  assert.equal(parseNotice({ title: 'Payment', text: 'Payment of ₦300 processed' }).kind, 'check', 'unclear direction is asked about, not guessed');
  assert.equal(parseNotice({ title: 'Hello', text: 'Welcome back' }).kind, 'ignore');
});
test('the OPay and PalmPay alerts for the same ₦100 become ONE transfer, but unrelated ones do not', () => {
  const T = 1_765_000_000_000, items = [
    { id: 'a', app: 'OPay', ...OPAY, ts: T + 40_000 }, { id: 'b', app: 'PalmPay', ...PALM, ts: T },
    { id: 'c', app: 'Moniepoint', ...MONIE, ts: T + 3_600_000 },
    { id: 'd', app: 'Moniepoint', title: "Congratulations, you've been rewarded", text: "you've received ₦10 in your rewards", ts: T + 5_000_000 },
    { id: 'e', app: 'Pinterest', title: 'Still searching?', text: 'Explore ideas ₦1', ts: T }, { id: 'f', app: 'Moniepoint', title: 'Ad', text: 'Temu Shein', ts: T },
  ];
  const r = draftsFrom(items);
  assert.equal(r.rows.length, 2); const mv = r.rows[0];
  assert.deepEqual([mv.type, mv.amount, mv.fromApp, mv.toApp, mv.description, mv.ids.sort()], ['transfer', '100.00', 'palmpay', 'opay', 'PalmPay to OPay', ['a', 'b']]);
  assert.deepEqual([r.rows[1].type, r.rows[1].amount, r.rows[1].notes], ['expense', '400.00', 'Moniepoint notification, ref 2MPT9b1qw']);
  assert.deepEqual(r.checks.map((c) => [c.ids[0], c.appLabel]), [['d', 'Moniepoint']]); assert.deepEqual(r.ignored.sort(), ['e', 'f']);
  // same amount but too far apart, or both the same direction, is NOT a pair
  const far = draftsFrom([{ id: 'a', app: 'OPay', ...OPAY, ts: T }, { id: 'b', app: 'PalmPay', ...PALM, ts: T + 3_600_000 }]); assert.deepEqual(far.rows.map((x) => x.type).sort(), ['expense', 'income']);
  const same = pairTransfers([{ type: 'expense', amount: '100.00', app: 'opay', ts: T, ids: ['x'] }, { type: 'expense', amount: '100.00', app: 'palmpay', ts: T, ids: ['y'] }]); assert.equal(same.length, 2);
});
test('the same alert posted twice is counted once, and apps are found by the name shown on the phone, not by package id', () => {
  const T = 1_765_000_000_000, r = draftsFrom([{ id: '1', app: 'OPay', ...OPAY, ts: T }, { id: '2', app: 'OPay', ...OPAY, ts: T + 20_000 }]);
  assert.equal(r.rows.length, 1); assert.deepEqual(r.rows[0].ids, ['1', '2']);
  assert.deepEqual(['OPay', 'PalmPay', 'Moniepoint', 'Moniepoint Business', 'MTN MoMo', 'MoMo', 'Pinterest'].map((n) => appOf(n)?.key ?? null), ['opay', 'palmpay', 'moniepoint', 'moniepoint', 'momo', 'momo', null]);
  assert.equal(accountForApp('palmpay', [{ id: 'x', name: 'Cash' }, { id: 'p', name: 'My PalmPay' }]), 'p'); assert.equal(accountForApp('opay', [{ id: 'x', name: 'Cash' }]), '');
});
