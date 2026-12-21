// Orbit -> Pulsar Library sync. Opt-in, idempotent, and only ever run inside a request that has passed the Finance PIN gate
// (see routes/pulsarsync.js: every route uses guard(), so a locked Orbit cannot reach this file at all).
//
//  - Writes straight into Pulsar's own collections (pulsar_libraries / shelves / books / nodes) in the same shapes Pulsar itself uses,
//    after checking Pulsar is installed and enabled and the person holds pulsar.page.write. If not, it does nothing and says why.
//  - Every synced book and page carries a deterministic key, e.g. "orbit:<ownerId>:statement:2026-12". Running again finds the book by
//    that key and rewrites its page in place; it never adds a second one. A content hash makes an unchanged month a true no-op.
//  - If the person trashes a synced page or deletes a synced book, automatic runs leave it alone (their decision); "Sync now" with
//    force recreates it.
import { createHash } from 'node:crypto';
import { v, allowKeys } from '../../../shared/validate.js';
import { badRequest, conflict } from '../../../shared/errors.js';
import { newId, nowIso } from '../../../shared/ids.js';
import { blocksPlain, blockLinks, sanitizeHtml } from '../../pulsar/lib/inline.js';
import { todayIn } from './dates.js';
import { buildStatement, buildSnapshot, statementMarkdown, snapshotMarkdown, markdownToBlocks, monthName, lastCompletedMonth } from './statements.js';
import { makeLoanLimitOps } from './loanlimit.js';

export const SYNC_DEFAULTS = Object.freeze({ enabled: false, statements: true, snapshots: true, libraryId: null, statementShelfId: null, snapshotShelfId: null,
  lastSyncedAt: null, lastStatus: 'never', lastMessage: '', synced: {} });
export const syncKeyOf = (ownerId, kind, month) => `orbit:${ownerId}:${kind}:${month}`;
const MAX_REMEMBERED = 60, AUTO_EVERY_MS = 10 * 60_000;
const sha = (t) => createHash('sha256').update(t).digest('hex').slice(0, 24);
const PALETTE = { statement: ['#9B4722', '#F7E0B5'], snapshot: ['#2B3A42', '#FF9F66'] };

export function makePulsarSync({ s, store }) {
  const { col, all, audit, storage } = store;
  const lib = s.storage.collection('pulsar_libraries', { indexes: ['ownerId'] }), shelves = s.storage.collection('pulsar_shelves', { indexes: ['ownerId'] });
  const books = s.storage.collection('pulsar_books', { indexes: ['ownerId'] }), nodes = s.storage.collection('pulsar_nodes', { indexes: ['ownerId'] });
  const running = new Set(), lastAuto = new Map(), loan = makeLoanLimitOps(store);

  async function availability(user) {
    if (!(await s.installer.isActive('pulsar'))) return { available: false, reason: 'unavailable', message: 'Pulsar is not installed or is turned off, so nothing was synced.' };
    if (!(await s.permissions.can(user, 'pulsar.page.write'))) return { available: false, reason: 'forbidden', message: 'You do not have permission to write to Pulsar, so nothing was synced.' };
    return { available: true, reason: null, message: '' };
  }
  const cfgOf = async (user) => ({ ...SYNC_DEFAULTS, ...((await col.settings.get(user.id))?.pulsarSync || {}) });
  const saveCfg = async (user, patch) => (await col.settings.update(user.id, { pulsarSync: { ...(await cfgOf(user)), ...patch } })).pulsarSync;
  const publicCfg = ({ synced, ...c }) => ({ ...c, syncedCount: Object.keys(synced || {}).length });

  async function ownLibrary(user, id) { const l = id ? await lib.get(id) : null; return l && l.ownerId === user.id ? l : null; }
  async function ownShelf(user, id, libraryId) { const x = id ? await shelves.get(id) : null; return x && x.ownerId === user.id && x.libraryId === libraryId ? x : null; }

  async function status(user) {
    const [cfg, av] = await Promise.all([cfgOf(user), availability(user)]);
    let libraries = [];
    if (av.available) {
      const [ls, sh] = await Promise.all([lib.find({ where: { ownerId: user.id }, limit: 200 }), shelves.find({ where: { ownerId: user.id }, limit: 2000 })]);
      libraries = ls.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((l) => ({ id: l.id, name: l.name, linked: (l.linkedApps || []).some((x) => x.appId === 'finance'), shelves: sh.filter((x) => x.libraryId === l.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((x) => ({ id: x.id, name: x.name })) }));
    }
    return { config: publicCfg(cfg), pulsar: av, libraries };
  }

  async function configure(user, b) {
    const a = allowKeys(v.object(b), ['enabled', 'statements', 'snapshots', 'libraryId', 'statementShelfId', 'snapshotShelfId']), patch = {};
    for (const k of ['enabled', 'statements', 'snapshots']) if (k in a) { if (typeof a[k] !== 'boolean') throw badRequest(`${k} must be true or false`, 'validation_error'); patch[k] = a[k]; }
    const cur = await cfgOf(user), libraryId = 'libraryId' in a ? a.libraryId || null : cur.libraryId;
    if ('libraryId' in a || 'statementShelfId' in a || 'snapshotShelfId' in a) {
      const av = await availability(user); if (!av.available) throw conflict(av.message, av.reason);
      if (libraryId && !(await ownLibrary(user, libraryId))) throw badRequest('Choose one of your own Pulsar libraries', 'unknown_library');
      patch.libraryId = libraryId;
      for (const k of ['statementShelfId', 'snapshotShelfId']) {
        const id = k in a ? a[k] || null : ('libraryId' in a && libraryId !== cur.libraryId ? null : cur[k]); // a different library forgets the old shelves
        if (id && !(await ownShelf(user, id, libraryId))) throw badRequest('Choose a shelf that is in the chosen library', 'unknown_shelf');
        patch[k] = id;
      }
    }
    if (patch.enabled === true && !(patch.libraryId ?? cur.libraryId)) throw badRequest('Choose a Pulsar library first, then turn automatic sync on', 'not_configured');
    const out = await saveCfg(user, patch);
    await audit(user.id, { action: 'pulsar_sync.config', entityType: 'settings', entityId: user.id, source: 'manual', changes: Object.fromEntries(Object.keys(patch).map((k) => [k, [cur[k] ?? null, patch[k]]])) });
    return publicCfg(out);
  }

  // One dedicated library, already linked to Orbit, with a shelf for each kind of page.
  async function createLibrary(user, b = {}) {
    const av = await availability(user); if (!av.available) throw conflict(av.message, av.reason);
    const name = v.string(b.name ?? 'Orbit', 'name', { min: 1, max: 80 }), now = nowIso();
    return storage.transaction(async () => {
      const l = await lib.insert({ id: newId('lib'), ownerId: user.id, name, description: 'Statements and financial updates from Orbit.', theme: 'walnut', icon: 'bookshelf', linkedApps: [{ appId: 'finance', note: 'Orbit statements and updates' }], order: Date.now(), createdAt: now, updatedAt: now });
      const mk = (n, i) => shelves.insert({ id: newId('shf'), ownerId: user.id, libraryId: l.id, name: n, description: '', order: Date.now() + i, createdAt: now, updatedAt: now });
      const st = await mk('Monthly Statements', 0), up = await mk('Financial Updates', 1);
      await saveCfg(user, { libraryId: l.id, statementShelfId: st.id, snapshotShelfId: up.id });
      await audit(user.id, { action: 'pulsar_sync.library_create', entityType: 'settings', entityId: user.id, source: 'manual' });
      return { library: { id: l.id, name: l.name }, config: publicCfg(await cfgOf(user)) };
    });
  }

  async function world(user) {
    const [settings, accounts, txns, cats, setAsides, debts, budgets, loanLimit] = await Promise.all([col.settings.get(user.id), all(col.accounts, user.id), all(col.txns, user.id), all(col.cats, user.id),
      all(col.setAsides, user.id), all(col.debts, user.id), all(col.budgets, user.id), loan.get(user)]);
    return { settings, accounts, txns, cats, setAsides, debts, budgets, loanLimit, today: todayIn(settings.timezone) };
  }

  // Creates or updates ONE book + page for a sync key. Returns what happened.
  async function upsert(user, cfg, item, { force }) {
    const { key, title, summary, md, shelfId, tag } = item, hash = sha(md), now = nowIso();
    return storage.transaction(async () => {
      const book = (await books.find({ where: { ownerId: user.id, syncKey: key }, limit: 5 }))[0] || null;
      const node = book?.nodeId ? await nodes.get(book.nodeId) : null, ownNode = node && node.ownerId === user.id ? node : null;
      const blocks = markdownToBlocks(md, newId).map((b) => ({ ...b, ...(b.html !== undefined ? { html: sanitizeHtml(b.html) } : {}), ...(b.rows ? { rows: b.rows.map((r) => r.map(sanitizeHtml)) } : {}) }));
      const derived = { blocks, plain: blocksPlain(blocks), links: blockLinks(blocks) };
      if (book && ownNode) {
        if (ownNode.trashedAt && !force) return { key, action: 'skipped', reason: 'trashed', bookId: book.id, nodeId: ownNode.id };
        if (book.syncHash === hash && !ownNode.trashedAt) return { key, action: 'unchanged', bookId: book.id, nodeId: ownNode.id };
        await nodes.update(ownNode.id, { ...derived, title, rev: (ownNode.rev || 1) + 1, ...(ownNode.trashedAt ? { trashedAt: null, trashRoot: null } : {}) });
        await books.update(book.id, { title, summary, syncHash: hash, syncedAt: now, updatedAt: now });
        return { key, action: 'updated', bookId: book.id, nodeId: ownNode.id };
      }
      if (!book && cfg.synced?.[key] && !force) return { key, action: 'skipped', reason: 'removed', bookId: null, nodeId: null }; // you deleted it from Pulsar: do not bring it back unasked
      const sh = await ownShelf(user, shelfId, cfg.libraryId);
      if (!sh) return { key, action: 'skipped', reason: 'no_shelf', bookId: null, nodeId: null };
      let nodeId = ownNode?.id;
      if (!ownNode) {
        nodeId = newId('pg');
        await nodes.insert({ id: nodeId, ownerId: user.id, kind: 'page', parentId: null, dbId: null, title, icon: '', cover: '', tags: [], favorite: false, journalDate: null, trashedAt: null, trashRoot: null,
          order: Date.now(), ...derived, props: {}, schema: null, rev: 1, schemaVersion: 1, syncKey: key, syncSource: 'orbit', createdAt: now, updatedAt: now });
      } else await nodes.update(ownNode.id, { ...derived, title, rev: (ownNode.rev || 1) + 1 });
      if (book) { await books.update(book.id, { nodeId, title, summary, syncHash: hash, syncedAt: now, updatedAt: now }); return { key, action: 'updated', bookId: book.id, nodeId }; }
      const [bg, fg] = PALETTE[tag];
      const nb = await books.insert({ id: newId('bk'), ownerId: user.id, libraryId: sh.libraryId, shelfId: sh.id, title, author: 'Orbit', status: 'finished', pages: 0, currentPage: 0, rating: 0, spineColor: bg, accentColor: fg,
        binding: 'cloth', height: tag === 'statement' ? 190 : 172, thickness: 36, coverUrl: '', summary, tags: ['orbit', tag], nodeId, boardId: null, order: Date.now(),
        syncKey: key, syncSource: 'orbit', syncHash: hash, syncedAt: now, createdAt: now, updatedAt: now });
      return { key, action: 'created', bookId: nb.id, nodeId };
    });
  }

  // reason: 'manual' (the Sync now button), 'unlock' / 'auto' (after the PIN was entered), 'export' (a statement was exported).
  async function run(user, { reason = 'manual', force = false } = {}) {
    const cfg = await cfgOf(user), manual = reason === 'manual';
    if (!manual && !cfg.enabled) return { status: 'disabled', message: 'Automatic sync is off.', items: [] };
    const av = await availability(user);
    if (!av.available) { await saveCfg(user, { lastStatus: av.reason, lastMessage: av.message }); return { status: av.reason, message: av.message, items: [] }; }
    if (!cfg.libraryId || !(await ownLibrary(user, cfg.libraryId))) {
      const message = cfg.libraryId ? 'The Pulsar library you chose no longer exists. Choose another.' : 'Choose a Pulsar library first.';
      await saveCfg(user, { lastStatus: 'not_configured', lastMessage: message }); return { status: 'not_configured', message, items: [] };
    }
    if (running.has(user.id)) return { status: 'busy', message: 'A sync is already running.', items: [] };
    running.add(user.id);
    try {
      const w = await world(user), items = [], thisMonth = w.today.slice(0, 7), prev = lastCompletedMonth(w.today);
      if (cfg.statements) { const r = buildStatement(w, prev), md = statementMarkdown(r); items.push({ key: syncKeyOf(user.id, 'statement', prev), title: `Orbit statement: ${monthName(prev)}`, summary: `Income, spending, categories and balances for ${monthName(prev)}.`, md, shelfId: cfg.statementShelfId || cfg.snapshotShelfId, tag: 'statement' }); }
      if (cfg.snapshots) { const r = buildSnapshot(w), md = snapshotMarkdown(r); items.push({ key: syncKeyOf(user.id, 'snapshot', thisMonth), title: `Orbit update: ${monthName(thisMonth)}`, summary: 'Set Asides, debts, monthly loan limit and budgets, refreshed in place.', md, shelfId: cfg.snapshotShelfId || cfg.statementShelfId, tag: 'snapshot' }); }
      if (!items.length) { const message = 'Turn on statements or financial updates to sync them.'; await saveCfg(user, { lastStatus: 'not_configured', lastMessage: message }); return { status: 'not_configured', message, items: [] }; }
      const done = [], synced = { ...cfg.synced };
      for (const it of items) { const r = await upsert(user, cfg, it, { force }); done.push(r); if (r.action === 'created' || r.action === 'updated' || r.action === 'unchanged') synced[it.key] = { hash: sha(it.md), at: nowIso() }; }
      const kept = Object.fromEntries(Object.entries(synced).sort((a, b) => (a[1].at < b[1].at ? 1 : -1)).slice(0, MAX_REMEMBERED));
      const n = (a) => done.filter((x) => x.action === a).length, wrote = n('created') + n('updated');
      const message = [wrote ? `${wrote} page${wrote === 1 ? '' : 's'} written` : 'Everything was already up to date', n('skipped') ? `${n('skipped')} skipped` : ''].filter(Boolean).join(', ') + '.';
      const st = wrote ? 'ok' : n('skipped') && !n('unchanged') ? 'skipped' : 'unchanged';
      await saveCfg(user, { lastStatus: st, lastMessage: message, synced: kept, ...(wrote || st === 'unchanged' ? { lastSyncedAt: nowIso() } : {}) });
      if (wrote) await audit(user.id, { action: 'pulsar_sync.run', entityType: 'settings', entityId: user.id, source: reason === 'manual' ? 'manual' : 'auto', changes: { pages: [null, wrote] } });
      return { status: st, message, items: done };
    } finally { running.delete(user.id); }
  }

  // After an unlock (and after exporting a statement). Cheap to call: it does nothing unless sync is on, and looks at most every 10 minutes.
  async function auto(user, { reason = 'unlock' } = {}) {
    const cfg = await cfgOf(user);
    if (!cfg.enabled) return { status: 'disabled', message: 'Automatic sync is off.', items: [] };
    const last = lastAuto.get(user.id) || 0;
    if (reason !== 'export' && Date.now() - last < AUTO_EVERY_MS) return { status: 'throttled', message: 'Checked a moment ago.', items: [] };
    lastAuto.set(user.id, Date.now());
    return run(user, { reason });
  }
  return { status, configure, createLibrary, run, auto, availability };
}
