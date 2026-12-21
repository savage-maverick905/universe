// Set Asides API. Every route needs the Universe session AND the Finance PIN unlock (guard), and every document is read through own().
// Nothing here changes a balance: spending from a Set Aside goes through POST /transactions with a setAsideId (txn.js).
import { v, allowKeys } from '../../../../shared/validate.js';
import { reply } from '../../../../http/http.js';
import { makeSetAsideOps } from '../setasides.js';

export function setAsideRoutes({ router, store, guard, P }) {
  const ops = makeSetAsideOps(store), use = (h, o) => guard('finance.access', h, o);
  const strip = ({ ownerId, ...d }) => d;
  const withState = async (user, sa) => (await ops.list(user, { all: true })).find((x) => x.id === sa.id);

  router.add('GET', `${P}/set-asides`, use(async ({ user, query }) => ({ setAsides: await ops.list(user, { all: query.get('all') === 'true', accountId: query.get('accountId') || null }) })));
  // Names only (no amounts): what Orbit hands to the Android alert popup so a bank alert can be tagged to a Set Aside.
  router.add('GET', `${P}/set-asides/labels`, use(async ({ user }) => ({ labels: await ops.labels(user) })));
  router.add('GET', `${P}/set-asides/:id`, use(async ({ user, params }) => ops.detail(user, params.id)));

  const KEYS = ['parentAccountId', 'name', 'purpose', 'notes', 'amount', 'target', 'currency', 'includeInBalance'];
  router.add('POST', `${P}/set-asides`, use(async ({ user, body }) => {
    const sa = await ops.create(user, allowKeys(v.object(body), KEYS));
    return reply(201, { setAside: await withState(user, sa) });
  }));
  router.add('PATCH', `${P}/set-asides/:id`, use(async ({ user, params, body }) => {
    const sa = await ops.update(user, params.id, allowKeys(v.object(body), ['name', 'purpose', 'notes', 'target', 'includeInBalance', 'expectedVersion']));
    return { setAside: await withState(user, sa) };
  }));
  router.add('POST', `${P}/set-asides/:id/top-up`, use(async ({ user, params, body }) => {
    const sa = await ops.topUp(user, params.id, allowKeys(v.object(body), ['amount', 'note']));
    return { setAside: await withState(user, sa) };
  }));
  // Releasing gives earmarked money back to the account's available balance. Leave out the amount to release everything (which dissolves it).
  router.add('POST', `${P}/set-asides/:id/release`, use(async ({ user, params, body }) => {
    const sa = await ops.release(user, params.id, allowKeys(v.object(body ?? {}), ['amount', 'note']));
    return { setAside: await withState(user, sa) };
  }));
  router.add('POST', `${P}/set-asides/:id/dissolve`, use(async ({ user, params }) => {
    const sa = await ops.release(user, params.id, {});
    return { setAside: await withState(user, sa) };
  }));
}
