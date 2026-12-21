// Set Asides: money you have marked as spoken for INSIDE one account. See the rules at the top of ledger.js.
// Nothing here moves cash. Spending from a Set Aside is an ordinary expense / transfer / decrease-adjustment recorded through
// txn.js with a setAsideId, so the parent account's balance stays exactly what the ledger says. This file only keeps the
// earmark bookkeeping (create, edit, top up, release) and the dissolve / wake-up that follows a spend, a void or an edit.
import { badRequest, conflict, notFound } from '../../../shared/errors.js';
import { newId, nowIso } from '../../../shared/ids.js';
import { parseMoney, formatMoney, MoneyError } from './money.js';
import { accountBalances, setAsideState, spendIndex, accountAvailability, isPosted } from './ledger.js';

export const MAX_ACTIVE_PER_ACCOUNT = 50;
const MAX_EVENTS = 200;
const strip = ({ ownerId, ...d }) => d;
const bump = (d) => ({ version: (d.version || 1) + 1 });
const text = (x, name, max) => {
  if (x == null || x === '') return '';
  if (typeof x !== 'string' || x.trim().length > max) throw badRequest(`${name} must be text of at most ${max} characters`, 'validation_error');
  return x.trim();
};

export function makeSetAsideOps(store) {
  const { col, all, own, audit, diff, storage } = store;

  const spendsOf = async (ownerId, id) => col.txns.find({ where: { ownerId, setAsideId: id }, limit: 10000 });
  const amount = (st, x, cur, name) => {
    try {
      const m = typeof x === 'number' && Number.isSafeInteger(x) ? x : parseMoney(x, cur, st.customCurrencies);
      if (!Number.isSafeInteger(m) || m < 1) throw new MoneyError(`${name} must be greater than zero`);
      return m;
    } catch (e) { if (e instanceof MoneyError) throw badRequest(e.message, 'invalid_amount'); throw e; }
  };

  // Money in the account that is not already spoken for by an active Set Aside: the most a new earmark may take.
  async function unallocated(ownerId, account, { exceptId = null } = {}) {
    const [txns, sas] = await Promise.all([all(col.txns, ownerId), all(col.setAsides, ownerId)]);
    const mine = txns.filter((t) => t.accountId === account.id || t.toAccountId === account.id);
    const balance = accountBalances([account], mine).get(account.id) || 0, idx = spendIndex(txns);
    const spoken = sas.filter((x) => x.parentAccountId === account.id && x.status === 'active' && x.id !== exceptId).reduce((t, x) => t + Math.max(0, setAsideState(x, idx).remainingMinor), 0);
    return { balance, spoken, free: balance - spoken };
  }

  const view = (sa, idx, accounts) => ({ ...strip(sa), ...setAsideState(sa, idx), parentName: accounts?.find((a) => a.id === sa.parentAccountId)?.name || '' });

  async function list(user, { all: withDissolved = false, accountId = null } = {}) {
    const [sas, accounts, txns] = await Promise.all([all(col.setAsides, user.id), all(col.accounts, user.id), all(col.txns, user.id)]), idx = spendIndex(txns);
    return sas.filter((x) => (withDissolved || x.status === 'active') && (!accountId || x.parentAccountId === accountId))
      .sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1) || (a.createdAt < b.createdAt ? -1 : 1)).map((x) => view(x, idx, accounts));
  }
  // Names and ids only. This is what the Android overlay is given: never an amount.
  async function labels(user) {
    const [sas, accounts] = await Promise.all([all(col.setAsides, user.id), all(col.accounts, user.id)]);
    return sas.filter((x) => x.status === 'active').sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((x) => ({ id: x.id, name: x.name, parentAccountId: x.parentAccountId, parentName: accounts.find((a) => a.id === x.parentAccountId)?.name || '' }));
  }

  async function create(user, b) {
    const st = await col.settings.get(user.id);
    return storage.transaction(async () => {
      const parent = await own(col.accounts, b.parentAccountId, user.id, 'Account');
      if (parent.archived) throw badRequest(`${parent.name} is archived`, 'account_archived');
      if (b.currency && b.currency !== parent.currency) throw badRequest(`A Set Aside uses its account's currency (${parent.currency})`, 'currency_mismatch');
      const name = text(b.name, 'name', 60); if (!name) throw badRequest('Give the Set Aside a name', 'validation_error');
      const amountMinor = amount(st, b.amount, parent.currency, 'The amount');
      const targetMinor = b.target == null || b.target === '' ? null : amount(st, b.target, parent.currency, 'The target');
      const mine = (await all(col.setAsides, user.id)).filter((x) => x.parentAccountId === parent.id && x.status === 'active');
      if (mine.length >= MAX_ACTIVE_PER_ACCOUNT) throw conflict(`An account can have at most ${MAX_ACTIVE_PER_ACCOUNT} active Set Asides`, 'too_many');
      if (mine.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw conflict(`${parent.name} already has a Set Aside called "${name}"`, 'duplicate_name');
      const room = await unallocated(user.id, parent);
      if (amountMinor > room.free) throw conflict(`Only ${formatMoney(Math.max(0, room.free), parent.currency, st.customCurrencies)} of ${parent.name} is not already set aside`, 'set_aside_exceeds_balance');
      const now = nowIso();
      const sa = await col.setAsides.insert({ id: newId('sa'), schemaVersion: 1, ownerId: user.id, parentAccountId: parent.id, name, purpose: text(b.purpose, 'purpose', 120), notes: text(b.notes, 'notes', 500),
        currency: parent.currency, amountMinor, targetMinor, includeInBalance: b.includeInBalance === true, status: 'active', dissolvedAt: null, dissolvedReason: null, events: [], version: 1, createdAt: now, updatedAt: now });
      await audit(user.id, { action: 'set_aside.create', entityType: 'set_aside', entityId: sa.id, source: 'manual' });
      return sa;
    });
  }

  async function update(user, id, b) {
    const st = await col.settings.get(user.id);
    return storage.transaction(async () => {
      const old = await own(col.setAsides, id, user.id, 'Set Aside');
      if (Number.isInteger(b.expectedVersion) && b.expectedVersion !== old.version) throw conflict('This Set Aside was changed somewhere else. Reload and try again.', 'stale');
      if (old.status !== 'active') throw conflict('This Set Aside has been dissolved. Its history is kept but it can no longer be edited.', 'dissolved');
      const f = {};
      if ('name' in b) {
        f.name = text(b.name, 'name', 60); if (!f.name) throw badRequest('Give the Set Aside a name', 'validation_error');
        const twin = (await all(col.setAsides, user.id)).some((x) => x.id !== old.id && x.parentAccountId === old.parentAccountId && x.status === 'active' && x.name.toLowerCase() === f.name.toLowerCase());
        if (twin) throw conflict(`You already have a Set Aside called "${f.name}" in that account`, 'duplicate_name');
      }
      if ('purpose' in b) f.purpose = text(b.purpose, 'purpose', 120);
      if ('notes' in b) f.notes = text(b.notes, 'notes', 500);
      if ('target' in b) f.targetMinor = b.target == null || b.target === '' ? null : amount(st, b.target, old.currency, 'The target');
      if ('includeInBalance' in b) { if (typeof b.includeInBalance !== 'boolean') throw badRequest('includeInBalance must be true or false', 'validation_error'); f.includeInBalance = b.includeInBalance; }
      const sa = await col.setAsides.update(old.id, { ...f, ...bump(old), updatedAt: nowIso() });
      await audit(user.id, { action: 'set_aside.update', entityType: 'set_aside', entityId: sa.id, source: 'manual', changes: diff(old, sa, Object.keys(f)) });
      return sa;
    });
  }

  // Keeps the event list short: the oldest events are folded into the opening amount, so the earmark is exactly the same.
  const fold = (sa) => {
    const events = sa.events || []; if (events.length <= MAX_EVENTS) return { events, amountMinor: sa.amountMinor };
    const old = events.slice(0, events.length - MAX_EVENTS / 2); let base = sa.amountMinor;
    for (const e of old) base += e.kind === 'top_up' ? e.amountMinor : e.kind === 'release' ? -e.amountMinor : 0;
    return { events: events.slice(old.length), amountMinor: base };
  };

  async function topUp(user, id, b) {
    const st = await col.settings.get(user.id);
    return storage.transaction(async () => {
      const old = await own(col.setAsides, id, user.id, 'Set Aside');
      if (old.status !== 'active') throw conflict('This Set Aside has been dissolved', 'dissolved');
      const add = amount(st, b.amount, old.currency, 'The amount'), parent = await own(col.accounts, old.parentAccountId, user.id, 'Account');
      const room = await unallocated(user.id, parent);
      if (add > room.free) throw conflict(`Only ${formatMoney(Math.max(0, room.free), old.currency, st.customCurrencies)} of ${parent.name} is not already set aside`, 'set_aside_exceeds_balance');
      const next = { ...old, events: [...(old.events || []), { kind: 'top_up', amountMinor: add, at: nowIso(), note: text(b.note, 'note', 120) }] };
      const sa = await col.setAsides.update(old.id, { ...fold(next), ...bump(old), updatedAt: nowIso() });
      await audit(user.id, { action: 'set_aside.top_up', entityType: 'set_aside', entityId: sa.id, source: 'manual', changes: { addedMinor: [null, add] } });
      return sa;
    });
  }

  // Gives earmarked money back to the account's available balance. No cash moves. Releasing everything dissolves the Set Aside.
  async function release(user, id, b = {}) {
    const st = await col.settings.get(user.id);
    return storage.transaction(async () => {
      const old = await own(col.setAsides, id, user.id, 'Set Aside');
      if (old.status !== 'active') throw conflict('This Set Aside has already been dissolved', 'dissolved');
      const state = setAsideState(old, await spendsOf(user.id, old.id)), left = Math.max(0, state.remainingMinor);
      const all_ = b.amount == null || b.amount === '';
      const give = all_ ? left : amount(st, b.amount, old.currency, 'The amount');
      if (give > left) throw conflict(`Only ${formatMoney(left, old.currency, st.customCurrencies)} is left in this Set Aside`, 'release_exceeds');
      const now = nowIso(), whole = give === left;
      const next = { ...old, events: give ? [...(old.events || []), { kind: 'release', amountMinor: give, at: now, note: text(b.note, 'note', 120) }] : old.events || [] };
      const sa = await col.setAsides.update(old.id, { ...fold(next), ...(whole ? { status: 'dissolved', dissolvedAt: now, dissolvedReason: 'released' } : {}), ...bump(old), updatedAt: now });
      await audit(user.id, { action: whole ? 'set_aside.dissolve' : 'set_aside.release', entityType: 'set_aside', entityId: sa.id, source: 'manual', changes: { releasedMinor: [null, give] } });
      return sa;
    });
  }

  // Runs inside the SAME storage.transaction as the spend, void or edit that may have changed the balance of a Set Aside:
  //  - remaining fell to zero (or below)  -> dissolve it (reason "depleted")
  //  - it was dissolved for being depleted and money is back (void / smaller edit) -> make it active again
  // One you released or dissolved by hand stays dissolved: you decided that, a void must not undo it.
  async function reconcile(user, id) {
    if (!id) return null;
    const sa = await col.setAsides.get(id);
    if (!sa || sa.ownerId !== user.id) return null;
    const left = setAsideState(sa, await spendsOf(user.id, id)).remainingMinor, now = nowIso();
    if (sa.status === 'active' && left <= 0) {
      const u = await col.setAsides.update(id, { status: 'dissolved', dissolvedAt: now, dissolvedReason: 'depleted', ...bump(sa), updatedAt: now });
      await audit(user.id, { action: 'set_aside.dissolve', entityType: 'set_aside', entityId: id, source: 'auto', changes: { reason: [null, 'depleted'] } });
      return u;
    }
    if (sa.status === 'dissolved' && sa.dissolvedReason === 'depleted' && left > 0) {
      const u = await col.setAsides.update(id, { status: 'active', dissolvedAt: null, dissolvedReason: null, ...bump(sa), updatedAt: now });
      await audit(user.id, { action: 'set_aside.reactivate', entityType: 'set_aside', entityId: id, source: 'auto', changes: { reason: ['depleted', null] } });
      return u;
    }
    return sa;
  }

  // Active Set Asides that still have money, with how much each can take. Used to refuse a spend larger than what is left.
  async function room(ownerId) {
    const [sas, txns] = await Promise.all([all(col.setAsides, ownerId), all(col.txns, ownerId)]), idx = spendIndex(txns), out = new Map();
    for (const sa of sas) if (sa.status === 'active') out.set(sa.id, Math.max(0, setAsideState(sa, idx).remainingMinor));
    return out;
  }

  async function detail(user, id) {
    const sa = await own(col.setAsides, id, user.id, 'Set Aside'), [txns, accounts] = await Promise.all([spendsOf(user.id, id), all(col.accounts, user.id)]);
    const spends = txns.filter(isPosted).sort((a, b) => (`${a.localDate}|${a.occurredAt}` < `${b.localDate}|${b.occurredAt}` ? 1 : -1));
    return { setAside: view(sa, txns, accounts), transactions: spends.map(strip), events: sa.events || [] };
  }

  return { list, labels, create, update, topUp, release, reconcile, room, detail, unallocated, view, availabilityFor: accountAvailability };
}
