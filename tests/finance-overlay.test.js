// Orbit Android alert popup, web side: what you chose on the popup becomes review drafts, the popup settings are validated with the same
// limits as the phone, and every bridge call is a quiet no-op in a browser. (The Java side is checked by .github/workflows/android.yml.)
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { draftsFrom, applyChoices, cleanChoices, cleanOverlayConfig, OVERLAY_LIMITS, CHOICE_TYPES } from '../apps/finance/lib/notice.js';
import * as capture from '../apps/finance/lib/capture.js';
afterEach(() => { delete globalThis.UniverseNative; });

const OPAY_IN = { id: 'a1', app: 'OPay', title: 'Incoming Transfer Successful', text: 'CHIDI OKAFOR has sent you ₦5,000.00.', ts: 1_700_000_000_000 };
const PALM_OUT = { id: 'a2', app: 'PalmPay', title: 'Transfer Successful', text: 'Your transfer of NGN 1,200.00 to BOLT RIDES(OPay) has been confirmed by the beneficiary bank.', ts: 1_700_000_100_000 };
const MONIE_OUT = { id: 'a3', app: 'Moniepoint', title: 'Debit alert', text: 'Your account 596****531 was debited NGN400.00 for TRANSFER TO POS Transfer-ADA Moniepoint MFB', ts: 1_700_000_200_000 };
const UNCLEAR = { id: 'a4', app: 'OPay', title: 'Payment', text: 'Payment of ₦300 processed', ts: 1_700_000_300_000 };
const NOAMOUNT = { id: 'a5', app: 'OPay', title: 'Reversal', text: 'Something was reversed to your wallet.', ts: 1_700_000_400_000 };
const base = () => draftsFrom([OPAY_IN, PALM_OUT, MONIE_OUT, UNCLEAR]);
const SA = [{ id: 'sa_rent', parentAccountId: 'acc_palm' }];

test('popup choices are validated: only known groups and types, ids that look like ids, and a Set Aside needs its id', () => {
  const good = { id: 'a1', group: 'regular', type: 'income', ts: 5 };
  assert.deepEqual(cleanChoices([good, { id: 'a2', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 6 }]), [{ ...good }, { id: 'a2', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 6 }]);
  const bad = [null, 'x', {}, { id: 'a1', group: 'regular', type: 'borrowed' }, { id: 'a1', group: 'loan', type: 'expense' }, { id: 'a1', group: 'wat', type: 'income' }, { id: '<script>', group: 'regular', type: 'income' }, { id: 'a1', group: 'set_aside', type: 'expense' },
    { id: 'a1', group: 'set_aside', type: 'expense', setAsideId: 'x y' }, { id: 'a'.repeat(81), group: 'regular', type: 'income' }, { group: 'regular', type: 'income' }];
  assert.deepEqual(cleanChoices(bad), []); assert.deepEqual(cleanChoices('nope'), []); assert.deepEqual(cleanChoices(undefined), []);
  assert.equal(cleanChoices([{ id: 'a1', group: 'regular', type: 'income', ts: 'soon' }])[0].ts, 0);
  assert.deepEqual(Object.keys(CHOICE_TYPES), ['regular', 'loan', 'set_aside']);
});

test('a regular choice overrides what the alert text suggested, and a one-sided "transfer" asks for the other account', () => {
  const d = applyChoices(base(), [{ id: 'a1', group: 'regular', type: 'expense', ts: 1 }, { id: 'a3', group: 'regular', type: 'transfer', ts: 1 }]);
  assert.equal(d.rows.find((r) => r.ids.includes('a1')).type, 'expense'); // the text said money in; you said out, so out
  const t = d.rows.find((r) => r.ids.includes('a3')); assert.equal(t.type, 'transfer'); assert.equal(t.fromApp, 'moniepoint'); assert.equal(t.toApp, '', 'the receiving side is left for you to choose');
  const unchanged = d.rows.find((r) => r.ids.includes('a2')); assert.equal(unchanged.type, 'expense');
  assert.equal(d.checks.length, 1); assert.equal(base().checks.length, 1);
  // a transfer choice on money IN puts the app on the receiving side
  const inbound = applyChoices(base(), [{ id: 'a1', group: 'regular', type: 'transfer', ts: 1 }]).rows.find((r) => r.ids.includes('a1')); assert.deepEqual([inbound.fromApp, inbound.toApp], ['', 'opay']);
  assert.deepEqual(applyChoices(base(), []).rows, base().rows); assert.deepEqual(applyChoices(base(), null).rows, base().rows); // nothing chosen: nothing changes
});

test('the latest choice for an alert wins, and choices about alerts that are no longer there do nothing', () => {
  const d = applyChoices(base(), [{ id: 'a1', group: 'regular', type: 'expense', ts: 10 }, { id: 'a1', group: 'regular', type: 'income', ts: 20 }, { id: 'a1', group: 'regular', type: 'expense', ts: 5 }, { id: 'gone', group: 'loan', type: 'lent', ts: 1 }]);
  assert.equal(d.rows.find((r) => r.ids.includes('a1')).type, 'income'); assert.equal(d.loans.length, 0);
});

test('Set Aside choices: the alert becomes an expense paid from that Set Aside, in its account; one that no longer exists is ignored', () => {
  const choice = [{ id: 'a2', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 1 }];
  const r = applyChoices(base(), choice, SA).rows.find((x) => x.ids.includes('a2'));
  assert.deepEqual([r.type, r.setAsideId, r.setAsideAccountId, r.amount], ['expense', 'sa_rent', 'acc_palm', '1200.00']);
  const income = applyChoices(base(), [{ id: 'a1', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 1 }], SA).rows.find((x) => x.ids.includes('a1')); assert.equal(income.type, 'expense', 'you said you spent it from the Set Aside');
  const gone = applyChoices(base(), choice, []).rows.find((x) => x.ids.includes('a2')); assert.equal(gone.setAsideId, undefined); assert.equal(gone.type, 'expense'); // dissolved since: left as an ordinary alert for you to review
  assert.equal(applyChoices(base(), choice).rows.find((x) => x.ids.includes('a2')).setAsideId, undefined); // with no list of Set Asides nothing is assumed
});

test('loan choices leave the transaction list and become debts to record, with the direction the money moved', () => {
  const d = applyChoices(base(), [{ id: 'a1', group: 'loan', type: 'borrowed', ts: 1 }, { id: 'a2', group: 'loan', type: 'repayment', ts: 1 }]);
  assert.equal(d.rows.some((r) => r.ids.includes('a1') || r.ids.includes('a2')), false);
  assert.deepEqual(d.loans.map((l) => [l.kind, l.direction, l.amount, l.appLabel]), [['borrowed', 'in', '5000.00', 'OPay'], ['repayment', 'out', '1200.00', 'PalmPay']]);
  assert.equal(d.loans[0].counterparty, 'CHIDI OKAFOR'); assert.equal(d.loans[0].notes, 'OPay notification');
});

test('an alert Orbit was unsure about becomes a row once you say what it was, but one with no amount stays put', () => {
  const unsure = draftsFrom([UNCLEAR]); assert.equal(unsure.checks.length, 1);
  const d = applyChoices(unsure, [{ id: 'a4', group: 'regular', type: 'expense', ts: 1 }]);
  assert.equal(d.rows.length, 1); assert.deepEqual([d.rows[0].type, d.rows[0].amount], ['expense', '300.00']); assert.match(d.rows[0].description, /^OPay: Payment/); assert.equal(d.checks.length, 0);
  const loan = applyChoices(draftsFrom([UNCLEAR]), [{ id: 'a4', group: 'loan', type: 'lent', ts: 1 }]); assert.equal(loan.loans[0].kind, 'lent'); assert.equal(loan.checks.length, 0);
  // defensive: a check that somehow has no amount cannot become a row or a loan, so it stays for you to look at
  const odd = { rows: [], checks: [{ ids: ['a5'], app: 'opay', appLabel: 'OPay', title: 'Reversal', amount: '', date: '2026-12-01', ts: 1 }], ignored: [] };
  const kept = applyChoices(odd, [{ id: 'a5', group: 'regular', type: 'income', ts: 1 }]); assert.deepEqual([kept.rows.length, kept.loans.length, kept.checks.length], [0, 0, 1]);
});

test('two alerts that were already paired into one transfer are left alone by a regular or Set Aside choice', () => {
  const pair = draftsFrom([{ id: 'p1', app: 'PalmPay', title: 'Transfer Successful', text: 'Your transfer of NGN 100.00 to PROSPER UGBE-DEOJO UFARUNA(OPay) has been confirmed by the beneficiary bank.', ts: 1_700_000_000_000 },
    { id: 'p2', app: 'OPay', title: 'Incoming Transfer Successful', text: 'PROSPER UGBEDEOJO UFARUNA has sent you ₦100.00.', ts: 1_700_000_030_000 }]);
  assert.equal(pair.rows.length, 1); assert.equal(pair.rows[0].type, 'transfer');
  assert.equal(applyChoices(pair, [{ id: 'p1', group: 'regular', type: 'income', ts: 1 }]).rows[0].type, 'transfer');
  assert.equal(applyChoices(pair, [{ id: 'p2', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 1 }], SA).rows[0].type, 'transfer');
});

test('popup settings: the delay is whole seconds or minutes in range, the snooze is 1 to 720 minutes, and nothing odd gets through', () => {
  const ok = (o) => cleanOverlayConfig({ enabled: true, delay: 10, unit: 's', snoozeMinutes: 15, ...o });
  assert.deepEqual(ok({}).value, { enabled: true, delay: 10, unit: 's', snoozeMinutes: 15 });
  assert.equal(ok({ delay: 0 }).ok, true); assert.equal(ok({ delay: OVERLAY_LIMITS.secondsMax }).ok, true); assert.equal(ok({ delay: OVERLAY_LIMITS.secondsMax + 1 }).ok, false); assert.equal(ok({ delay: -1 }).ok, false);
  assert.equal(ok({ unit: 'm', delay: 1 }).ok, true); assert.equal(ok({ unit: 'm', delay: 0 }).ok, false); assert.equal(ok({ unit: 'm', delay: OVERLAY_LIMITS.minutesMax }).ok, true); assert.equal(ok({ unit: 'm', delay: OVERLAY_LIMITS.minutesMax + 1 }).ok, false);
  assert.deepEqual(ok({ unit: 'minutes', delay: '5', snoozeMinutes: '30' }).value, { enabled: true, delay: 5, unit: 'm', snoozeMinutes: 30 }); // typed text is accepted
  assert.equal(ok({ unit: 'seconds' }).value.unit, 's');
  for (const bad of [{ unit: 'h' }, { unit: 'days' }, { delay: 1.5 }, { delay: '1.5' }, { delay: 'soon' }, { delay: null }, { delay: NaN }, { snoozeMinutes: 0 }, { snoozeMinutes: 721 }, { snoozeMinutes: 2.5 }, { snoozeMinutes: 'x' }, { enabled: 'yes' }, { enabled: 1 }]) assert.equal(ok(bad).ok, false, JSON.stringify(bad));
  assert.ok(ok({ delay: 9999 }).errors.some((e) => /seconds/.test(e)));
  assert.equal(cleanOverlayConfig(null).ok, false); assert.equal(cleanOverlayConfig('x').ok, false); assert.equal(cleanOverlayConfig({ enabled: false, delay: 0, snoozeMinutes: 5 }).value.unit, 's'); // a missing unit means seconds
  assert.deepEqual(OVERLAY_LIMITS.snoozePresets, [5, 15, 30, 60]);
});

test('in a browser (no Android bridge) every popup call does nothing and nothing throws', () => {
  assert.equal(globalThis.UniverseNative, undefined);
  assert.deepEqual(capture.overlayStatus(), { supported: false, permission: false, enabled: false, delay: 10, unit: 's', snoozeMinutes: 15, pending: 0 });
  assert.equal(capture.overlaySupported(), false); assert.equal(capture.captureSupported(), false);
  assert.equal(capture.overlayOpenSettings(), undefined); assert.equal(capture.overlayClear(['a1']), undefined); assert.deepEqual(capture.overlayChoices(), []);
  assert.equal(capture.syncSetAsideLabels([{ id: 'sa_1', name: 'Rent', parentAccountId: 'a', parentName: 'OPay' }]), true); // accepted and remembered, but nothing is called
  assert.deepEqual(capture.overlayConfigure({ enabled: true, delay: 5, unit: 's', snoozeMinutes: 15 }), { ok: true, value: { enabled: true, delay: 5, unit: 's', snoozeMinutes: 15 } });
  assert.equal(capture.overlayConfigure({ enabled: true, delay: 99999, unit: 's', snoozeMinutes: 15 }).ok, false);
  assert.deepEqual(capture.pending(), { rows: [], checks: [], loans: [], ignored: [], count: 0 });
  assert.equal(capture.captureDrop(['a1']), undefined);
});

test('with the Android bridge present, settings and Set Aside names are handed over in the right shape, names only', () => {
  const sent = {};
  globalThis.UniverseNative = {
    overlayStatus: () => JSON.stringify({ supported: true, permission: true, enabled: true, delay: 2, unit: 'm', snoozeMinutes: 30, pending: 3 }),
    overlayConfig: (j) => { sent.config = JSON.parse(j); }, overlaySetAsides: (j) => { (sent.labels ??= []).push(JSON.parse(j)); },
    overlayOpenSettings: () => { sent.opened = true; }, overlayPending: () => JSON.stringify([{ id: 'a2', group: 'set_aside', type: 'expense', setAsideId: 'sa_rent', ts: 9 }, { id: '<bad>', group: 'regular', type: 'income' }]),
    overlayClear: (j) => { sent.cleared = JSON.parse(j); }, captureList: () => JSON.stringify([PALM_OUT, OPAY_IN]), captureStatus: () => JSON.stringify({ supported: true, enabled: true, count: 2, watch: ['opay'] }),
    captureDrop: (j) => { sent.dropped = JSON.parse(j); },
  };
  assert.deepEqual(capture.overlayStatus(), { supported: true, permission: true, enabled: true, delay: 2, unit: 'm', snoozeMinutes: 30, pending: 3 });
  capture.overlayOpenSettings(); assert.equal(sent.opened, true);
  assert.equal(capture.overlayConfigure({ enabled: false, delay: '3', unit: 'minutes', snoozeMinutes: '60' }).ok, true); assert.deepEqual(sent.config, { enabled: false, delay: 3, unit: 'm', snoozeMinutes: 60 });
  assert.equal(capture.overlayConfigure({ enabled: true, delay: -5, unit: 's', snoozeMinutes: 15 }).ok, false); assert.equal(sent.config.delay, 3, 'an invalid setting never reaches the phone');
  // labels: names only, even if a caller passes extra fields; and the same list is not sent twice
  const rich = [{ id: 'sa_1', name: 'Rent', parentAccountId: 'acc_1', parentName: 'OPay', remainingMinor: 5000000, amountMinor: 1, balance: 9, includeInBalance: true }, { name: 'no id' }, null];
  assert.equal(capture.syncSetAsideLabels(rich), true); assert.deepEqual(sent.labels.at(-1), [{ id: 'sa_1', name: 'Rent', parentAccountId: 'acc_1', parentName: 'OPay' }]);
  assert.equal(capture.syncSetAsideLabels(rich), false); assert.equal(sent.labels.length, 1);
  assert.doesNotMatch(JSON.stringify(sent.labels), /remaining|amount|balance|5000000/i);
  assert.equal(capture.syncSetAsideLabels(Array.from({ length: 150 }, (_, i) => ({ id: `s${i}`, name: 'x'.repeat(200) }))), true); assert.equal(sent.labels.at(-1).length, 100); assert.equal(sent.labels.at(-1)[0].name.length, 60);
  // pending() joins the raw alerts with what you chose on the popup (the invalid choice is dropped)
  const p = capture.pending([{ id: 'sa_rent', parentAccountId: 'acc_palm' }]);
  assert.equal(capture.overlayChoices().length, 1); assert.equal(p.rows.find((r) => r.ids.includes('a2')).setAsideId, 'sa_rent'); assert.equal(p.count, 2);
  capture.overlayClear(['a2', 'a2', '']); assert.deepEqual(sent.cleared, ['a2']); capture.overlayClear([]); assert.deepEqual(sent.cleared, ['a2']);
});
