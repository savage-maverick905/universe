// Pulsar Library Auto-Sync API. Every route sits behind guard(): a Universe session AND the Finance PIN unlock. A locked Orbit therefore
// can never start a sync, and the sync engine (pulsarSync.js) has no other way in.
import { v, allowKeys } from '../../../../shared/validate.js';
import { reply } from '../../../../http/http.js';
import { makePulsarSync } from '../pulsarSync.js';

export function pulsarSyncRoutes({ router, s, store, guard, P }) {
  const sync = makePulsarSync({ s, store }), use = (h, o) => guard('finance.access', h, o);
  router.add('GET', `${P}/pulsar-sync`, use(async ({ user }) => sync.status(user)));
  router.add('PUT', `${P}/pulsar-sync/config`, use(async ({ user, body }) => ({ config: await sync.configure(user, body) })));
  router.add('POST', `${P}/pulsar-sync/library`, use(async ({ user, body }) => reply(201, await sync.createLibrary(user, allowKeys(v.object(body ?? {}), ['name'])))));
  router.add('POST', `${P}/pulsar-sync/run`, use(async ({ user, body }) => {
    const b = allowKeys(v.object(body ?? {}), ['force']);
    return { ...(await sync.run(user, { reason: 'manual', force: b.force === true })), ...(await sync.status(user)) };
  }));
  // Called by the app right after the PIN is entered, and after a statement is exported. Does nothing unless the person turned sync on.
  router.add('POST', `${P}/pulsar-sync/auto`, use(async ({ user, body }) => {
    const b = allowKeys(v.object(body ?? {}), ['reason']);
    return sync.auto(user, { reason: b.reason === 'export' ? 'export' : 'unlock' });
  }));
}
