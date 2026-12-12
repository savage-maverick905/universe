// Pulsar Libraries & Bookshelves API. Loaded by server/index.js. Routes: /api/apps/pulsar/libraries*, /shelves*, /books*, /library/*
// Data: pulsar_libraries, pulsar_shelves, pulsar_books. Private to owner; libraries can be linked to other Universe apps.
import { v, allowKeys } from '../../../shared/validate.js';
import { notFound, badRequest } from '../../../shared/errors.js';
import { newId, nowIso } from '../../../shared/ids.js';
import { reply } from '../../../http/http.js';

const P = '/api/apps/pulsar';
const THEMES = ['walnut', 'oak', 'mahogany', 'birch', 'slate'];
const STATUSES = ['unread', 'reading', 'finished'];
const BINDINGS = ['cloth', 'leather', 'hardcover', 'paperback', 'foil'];
const COLOR = /^#[0-9a-fA-F]{6}$/;
const LINKABLE_APPS = [
  { id: 'dashboard', name: 'Dashboard', openUrl: '/dashboard/' },
  { id: 'finance', name: 'Orbit', openUrl: '/apps/finance/' },
  { id: 'nova', name: 'Nova', openUrl: '/apps/nova/' },
  { id: 'jupiter', name: 'Jupiter', openUrl: '/apps/jupiter/' },
  { id: 'inventory', name: 'Inventory', openUrl: '/apps/inventory/' },
];
const APP_IDS = new Set(LINKABLE_APPS.map((a) => a.id));
const DEFAULT_PALETTE = [
  ['#8B2635', '#F3D299'], ['#1E3A5F', '#E2C275'], ['#2D5A3D', '#E6D5A9'], ['#6B3E26', '#F0CFA0'],
  ['#4A2E5C', '#E4C580'], ['#9B4722', '#F7E0B5'], ['#1F4E5F', '#D9C498'], ['#5C2C2C', '#F2D399'],
  ['#2B3A42', '#FF9F66'], ['#7A4928', '#F6DFB7'], ['#3B4D2B', '#E9D8A6'], ['#5E2D4C', '#F1C88A'],
];

const str = (x, name, max, min = 0) => v.string(x ?? '', name, { min, max, trim: true });
const int = (x, lo, hi, d) => (Number.isInteger(x) && x >= lo && x <= hi ? x : d);
const numOrd = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

function cleanLinks(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw badRequest('linkedApps must be an array');
  const seen = new Set(), out = [];
  for (const item of raw) {
    const appId = typeof item === 'string' ? item : item?.appId;
    if (!APP_IDS.has(appId) || seen.has(appId)) continue;
    seen.add(appId);
    const note = typeof item === 'object' && item?.note ? str(item.note, 'note', 120) : '';
    out.push({ appId, note });
  }
  return out;
}

function hashPick(seed) {
  let h = 0;
  for (const ch of String(seed || 'book')) h = ((h * 31) + ch.charCodeAt(0)) >>> 0;
  return h;
}

export function registerLibrary({ router, s, nodes, can, srcOk }) {
  const libraries = s.storage.collection('pulsar_libraries', { indexes: ['ownerId'] });
  const shelves = s.storage.collection('pulsar_shelves', { indexes: ['ownerId'] });
  const books = s.storage.collection('pulsar_books', { indexes: ['ownerId'] });

  const ownLib = async (id, user) => { const d = await libraries.get(id); if (!d || d.ownerId !== user.id) throw notFound('Library not found'); return d; };
  const ownShelf = async (id, user) => { const d = await shelves.get(id); if (!d || d.ownerId !== user.id) throw notFound('Shelf not found'); return d; };
  const ownBook = async (id, user) => { const d = await books.get(id); if (!d || d.ownerId !== user.id) throw notFound('Book not found'); return d; };
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || '').localeCompare(b.createdAt || '');
  const syncNodeTitle = async (nodeId, title, user, now) => {
    if (!nodeId || !title) return;
    const nd = await nodes.get(nodeId);
    if (!nd || nd.ownerId !== user.id || nd.trashedAt || nd.title === title) return;
    await nodes.update(nodeId, { title: String(title).slice(0, 200), rev: (nd.rev || 1) + 1, updatedAt: now });
  };

  router.add('GET', `${P}/library/state`, async ({ user }) => {
    await can(user, 'page.read');
    const [libs, shfs, bks] = await Promise.all([
      libraries.find({ where: { ownerId: user.id }, limit: 500 }),
      shelves.find({ where: { ownerId: user.id }, limit: 2000 }),
      books.find({ where: { ownerId: user.id }, limit: 10000 }),
    ]);
    return {
      libraries: libs.sort(byOrder),
      shelves: shfs.sort(byOrder),
      books: bks.sort(byOrder),
      apps: LINKABLE_APPS,
    };
  });

  router.add('GET', `${P}/library/linked`, async ({ user, query }) => {
    await can(user, 'page.read');
    const appId = query.get('app') || '';
    if (!APP_IDS.has(appId)) throw badRequest('Unknown app id');
    const [libs, shfs, bks] = await Promise.all([
      libraries.find({ where: { ownerId: user.id }, limit: 500 }),
      shelves.find({ where: { ownerId: user.id }, limit: 2000 }),
      books.find({ where: { ownerId: user.id }, limit: 10000 }),
    ]);
    const matched = libs.filter((l) => (l.linkedApps || []).some((x) => x.appId === appId)).sort(byOrder);
    return {
      appId,
      libraries: matched.map((l) => {
        const link = (l.linkedApps || []).find((x) => x.appId === appId);
        const lShelves = shfs.filter((x) => x.libraryId === l.id);
        const lBooks = bks.filter((x) => x.libraryId === l.id).sort(byOrder);
        return {
          id: l.id,
          name: l.name,
          description: l.description || '',
          theme: l.theme || 'walnut',
          note: link?.note || '',
          shelfCount: lShelves.length,
          bookCount: lBooks.length,
          readingCount: lBooks.filter((b) => b.status === 'reading').length,
          openUrl: `/apps/pulsar/#/library/${l.id}`,
          previewBooks: lBooks.slice(0, 10).map((b) => ({
            id: b.id, title: b.title, author: b.author || '',
            spineColor: b.spineColor, accentColor: b.accentColor,
            binding: b.binding, height: b.height, thickness: b.thickness, status: b.status,
          })),
        };
      }),
    };
  });

  router.add('POST', `${P}/libraries`, async ({ user, body }) => {
    await can(user, 'page.write');
    const b = allowKeys(v.object(body), ['name', 'description', 'theme', 'icon', 'linkedApps', 'order', 'withDefaultShelf', 'shelves']);
    const now = nowIso();
    const lib = await libraries.insert({
      id: newId('lib'),
      ownerId: user.id,
      name: str(b.name || 'My Library', 'name', 80, 1),
      description: str(b.description ?? '', 'description', 300),
      theme: v.enum(b.theme || 'walnut', 'theme', THEMES),
      icon: str(b.icon ?? 'bookshelf', 'icon', 24) || 'bookshelf',
      linkedApps: cleanLinks(b.linkedApps),
      order: numOrd(b.order, Date.now()),
      createdAt: now,
      updatedAt: now,
    });
    const customNames = Array.isArray(b.shelves)
      ? b.shelves.map((x) => str(x, 'shelf', 80)).filter(Boolean).slice(0, 30)
      : [];
    const namesToMake = customNames.length
      ? customNames
      : b.withDefaultShelf !== false ? ['Main Shelf'] : [];
    const createdShelves = [];
    for (let i = 0; i < namesToMake.length; i++) {
      createdShelves.push(await shelves.insert({
        id: newId('shf'),
        ownerId: user.id,
        libraryId: lib.id,
        name: namesToMake[i],
        description: '',
        order: Date.now() + i,
        createdAt: now,
        updatedAt: now,
      }));
    }
    return reply(201, { library: lib, shelf: createdShelves[0] || null, shelves: createdShelves });
  });

  router.add('PATCH', `${P}/libraries/:id`, async ({ user, params, body }) => {
    await can(user, 'page.write');
    await ownLib(params.id, user);
    const b = allowKeys(v.object(body), ['name', 'description', 'theme', 'icon', 'linkedApps', 'order']);
    const patch = { updatedAt: nowIso() };
    if ('name' in b) patch.name = str(b.name, 'name', 80, 1);
    if ('description' in b) patch.description = str(b.description ?? '', 'description', 300);
    if ('theme' in b) patch.theme = v.enum(b.theme, 'theme', THEMES);
    if ('icon' in b) patch.icon = str(b.icon ?? 'bookshelf', 'icon', 24) || 'bookshelf';
    if ('linkedApps' in b) patch.linkedApps = cleanLinks(b.linkedApps);
    if ('order' in b) patch.order = numOrd(b.order, Date.now());
    const library = await libraries.update(params.id, patch);
    return { library };
  });

  router.add('DELETE', `${P}/libraries/:id`, async ({ user, params }) => {
    await can(user, 'page.delete');
    await ownLib(params.id, user);
    const [shfs, bks] = await Promise.all([
      shelves.find({ where: { ownerId: user.id, libraryId: params.id }, limit: 2000 }),
      books.find({ where: { ownerId: user.id, libraryId: params.id }, limit: 10000 }),
    ]);
    for (const bk of bks) await books.delete(bk.id);
    for (const sh of shfs) await shelves.delete(sh.id);
    await libraries.delete(params.id);
    return { ok: true, deletedShelves: shfs.length, deletedBooks: bks.length };
  });

  router.add('POST', `${P}/shelves`, async ({ user, body }) => {
    await can(user, 'page.write');
    const b = allowKeys(v.object(body), ['libraryId', 'name', 'description', 'order']);
    const lib = await ownLib(v.anyId(b.libraryId, 'libraryId'), user);
    const now = nowIso();
    const shelf = await shelves.insert({
      id: newId('shf'),
      ownerId: user.id,
      libraryId: lib.id,
      name: str(b.name || 'New Shelf', 'name', 80, 1),
      description: str(b.description ?? '', 'description', 240),
      order: numOrd(b.order, Date.now()),
      createdAt: now,
      updatedAt: now,
    });
    return reply(201, { shelf });
  });

  router.add('PATCH', `${P}/shelves/:id`, async ({ user, params, body }) => {
    await can(user, 'page.write');
    const cur = await ownShelf(params.id, user);
    const b = allowKeys(v.object(body), ['libraryId', 'name', 'description', 'order']);
    const patch = { updatedAt: nowIso() };
    if ('name' in b) patch.name = str(b.name, 'name', 80, 1);
    if ('description' in b) patch.description = str(b.description ?? '', 'description', 240);
    if ('order' in b) patch.order = numOrd(b.order, cur.order);
    if ('libraryId' in b && b.libraryId !== cur.libraryId) {
      const target = await ownLib(v.anyId(b.libraryId, 'libraryId'), user);
      patch.libraryId = target.id;
      const moved = await books.find({ where: { ownerId: user.id, shelfId: cur.id }, limit: 5000 });
      for (const bk of moved) await books.update(bk.id, { libraryId: target.id, updatedAt: patch.updatedAt });
    }
    const shelf = await shelves.update(params.id, patch);
    return { shelf };
  });

  router.add('DELETE', `${P}/shelves/:id`, async ({ user, params, query }) => {
    await can(user, 'page.delete');
    const cur = await ownShelf(params.id, user);
    const moveTo = query.get('moveTo') || '';
    const bks = await books.find({ where: { ownerId: user.id, shelfId: cur.id }, limit: 5000 });
    if (moveTo && moveTo !== cur.id) {
      const dest = await ownShelf(moveTo, user);
      const now = nowIso();
      for (const bk of bks) await books.update(bk.id, { shelfId: dest.id, libraryId: dest.libraryId, updatedAt: now });
    } else {
      for (const bk of bks) await books.delete(bk.id);
    }
    await shelves.delete(cur.id);
    return { ok: true, movedBooks: moveTo ? bks.length : 0, deletedBooks: moveTo ? 0 : bks.length };
  });

  const BOOK_KEYS = ['libraryId', 'shelfId', 'title', 'author', 'status', 'pages', 'currentPage', 'rating', 'spineColor', 'accentColor', 'binding', 'height', 'thickness', 'coverUrl', 'summary', 'tags', 'nodeId', 'boardId', 'order'];

  router.add('POST', `${P}/books`, async ({ user, body }) => {
    await can(user, 'page.write');
    const b = allowKeys(v.object(body), BOOK_KEYS);
    const sh = await ownShelf(v.anyId(b.shelfId, 'shelfId'), user);
    const title = str(b.title, 'title', 160, 1);
    const hVal = hashPick(`${title}:${b.author || ''}`);
    const [defBg, defFg] = DEFAULT_PALETTE[hVal % DEFAULT_PALETTE.length];
    const pages = int(b.pages, 0, 50000, 0);
    const currentPage = Math.min(pages || 50000, int(b.currentPage, 0, 50000, 0));
    const coverUrl = b.coverUrl ? String(b.coverUrl) : '';
    if (coverUrl && !srcOk(coverUrl)) throw badRequest('Cover image source is not allowed');
    if (b.spineColor && !COLOR.test(b.spineColor)) throw badRequest('spineColor must be a hex color');
    if (b.accentColor && !COLOR.test(b.accentColor)) throw badRequest('accentColor must be a hex color');
    const now = nowIso();
    const book = await books.insert({
      id: newId('bk'),
      ownerId: user.id,
      libraryId: sh.libraryId,
      shelfId: sh.id,
      title,
      author: str(b.author ?? '', 'author', 120),
      status: v.enum(b.status || 'unread', 'status', STATUSES),
      pages,
      currentPage,
      rating: int(b.rating, 0, 5, 0),
      spineColor: b.spineColor || defBg,
      accentColor: b.accentColor || defFg,
      binding: v.enum(b.binding || BINDINGS[hVal % BINDINGS.length], 'binding', BINDINGS),
      height: int(b.height, 150, 224, 166 + (hVal % 44)),
      thickness: int(b.thickness, 28, 58, 32 + (hVal % 20)),
      coverUrl,
      summary: str(b.summary ?? '', 'summary', 2000),
      tags: v.stringArray(b.tags || [], 'tags', { max: 20, itemMax: 32 }),
      nodeId: b.nodeId ? v.anyId(b.nodeId, 'nodeId') : null,
      boardId: b.boardId ? v.anyId(b.boardId, 'boardId') : null,
      order: numOrd(b.order, Date.now()),
      createdAt: now,
      updatedAt: now,
    });
    if (book.nodeId) await syncNodeTitle(book.nodeId, book.title, user, now);
    return reply(201, { book });
  });

  router.add('PATCH', `${P}/books/:id`, async ({ user, params, body }) => {
    await can(user, 'page.write');
    const cur = await ownBook(params.id, user);
    const b = allowKeys(v.object(body), BOOK_KEYS);
    const patch = { updatedAt: nowIso() };
    if ('shelfId' in b && b.shelfId !== cur.shelfId) {
      const sh = await ownShelf(v.anyId(b.shelfId, 'shelfId'), user);
      patch.shelfId = sh.id;
      patch.libraryId = sh.libraryId;
    }
    if ('title' in b) patch.title = str(b.title, 'title', 160, 1);
    if ('author' in b) patch.author = str(b.author ?? '', 'author', 120);
    if ('status' in b) patch.status = v.enum(b.status, 'status', STATUSES);
    if ('pages' in b) patch.pages = int(b.pages, 0, 50000, cur.pages || 0);
    if ('currentPage' in b) patch.currentPage = int(b.currentPage, 0, 50000, cur.currentPage || 0);
    if ('rating' in b) patch.rating = int(b.rating, 0, 5, 0);
    if ('spineColor' in b) { if (!COLOR.test(b.spineColor || '')) throw badRequest('spineColor must be a hex color'); patch.spineColor = b.spineColor; }
    if ('accentColor' in b) { if (!COLOR.test(b.accentColor || '')) throw badRequest('accentColor must be a hex color'); patch.accentColor = b.accentColor; }
    if ('binding' in b) patch.binding = v.enum(b.binding, 'binding', BINDINGS);
    if ('height' in b) patch.height = int(b.height, 150, 224, cur.height || 184);
    if ('thickness' in b) patch.thickness = int(b.thickness, 28, 58, cur.thickness || 38);
    if ('coverUrl' in b) { const u = b.coverUrl ? String(b.coverUrl) : ''; if (u && !srcOk(u)) throw badRequest('Cover image source is not allowed'); patch.coverUrl = u; }
    if ('summary' in b) patch.summary = str(b.summary ?? '', 'summary', 2000);
    if ('tags' in b) patch.tags = v.stringArray(b.tags || [], 'tags', { max: 20, itemMax: 32 });
    if ('nodeId' in b) patch.nodeId = b.nodeId ? v.anyId(b.nodeId, 'nodeId') : null;
    if ('boardId' in b) patch.boardId = b.boardId ? v.anyId(b.boardId, 'boardId') : null;
    if ('order' in b) patch.order = numOrd(b.order, cur.order);
    const totalPages = patch.pages ?? cur.pages ?? 0;
    if (totalPages > 0 && (patch.currentPage ?? cur.currentPage ?? 0) > totalPages) patch.currentPage = totalPages;
    const book = await books.update(params.id, patch);
    if (book.nodeId && ('nodeId' in b || 'title' in b)) {
      await syncNodeTitle(book.nodeId, book.title, user, patch.updatedAt);
    }
    return { book };
  });

  router.add('DELETE', `${P}/books/:id`, async ({ user, params }) => {
    await can(user, 'page.delete');
    await ownBook(params.id, user);
    await books.delete(params.id);
    return { ok: true };
  });

  router.add('POST', `${P}/books/:id/note`, async ({ user, params }) => {
    await can(user, 'page.write');
    const bk = await ownBook(params.id, user);
    const now = nowIso();
    const esc = (t) => String(t || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const blocks = [
      { id: newId('b'), type: 'callout', icon: 'book', html: `<b>${esc(bk.title)}</b>${bk.author ? ` — by ${esc(bk.author)}` : ''}` },
      ...(bk.summary ? [{ id: newId('b'), type: 'quote', html: esc(bk.summary) }] : []),
      { id: newId('b'), type: 'h2', html: 'Key Takeaways' },
      { id: newId('b'), type: 'ul', html: '' },
      { id: newId('b'), type: 'h2', html: 'Favorite Quotes & Highlights' },
      { id: newId('b'), type: 'quote', html: '' },
      { id: newId('b'), type: 'h2', html: 'Notes' },
      { id: newId('b'), type: 'p', html: '' },
    ];
    const plain = [bk.title, bk.author, bk.summary, 'Key Takeaways', 'Favorite Quotes & Highlights', 'Notes'].filter(Boolean).join(' ');
    const node = await nodes.insert({
      id: newId('pg'),
      ownerId: user.id,
      kind: 'page',
      parentId: null,
      dbId: null,
      title: bk.title,
      icon: 'book',
      cover: '',
      tags: [...new Set(['book', ...(bk.tags || [])])].slice(0, 30),
      favorite: false,
      journalDate: null,
      trashedAt: null,
      trashRoot: null,
      order: Date.now(),
      blocks,
      props: {},
      schema: null,
      plain,
      links: [],
      words: plain.split(/\s+/).filter(Boolean).length,
      rev: 1,
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
    });
    const book = await books.update(bk.id, { nodeId: node.id, updatedAt: now });
    return reply(201, { book, node });
  });
}
