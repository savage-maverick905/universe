// Pulsar Libraries & Bookshelves: CRUD, shelf moves, reading progress, one-click Pulsar note pages, cross-app linking, and user isolation.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, closeAll } from './helpers.js';
after(() => closeAll());
const B = '/api/apps/pulsar';

async function setup() {
  const t = await startTestApp();
  const admin = await t.login('admin@example.com', 'correct-horse-battery');
  await t.request('POST', '/api/apps/pulsar/install', { cookie: admin.cookie });
  const mk = async (email, roleId = 'resident') => {
    await t.request('POST', '/api/users', { cookie: admin.cookie, body: { email, displayName: email, password: 'a-decent-password', roleId } });
    return t.login(email, 'a-decent-password');
  };
  return { t, a: await mk('a@example.com'), b: await mk('b@example.com'), g: await mk('g@example.com', 'guest') };
}

test('libraries, shelves, books: CRUD, progress, linked note page, cross-app queries, and owner isolation', async () => {
  const { t, a, b, g } = await setup();
  const R = (m, p, c, body) => t.request(m, B + p, { cookie: c.cookie, body });

  assert.equal((await R('GET', '/library/state', g)).status, 403);
  assert.equal((await R('GET', '/library/linked?app=finance', g)).status, 403);
  assert.equal((await R('GET', '/library/linked?app=invalid', a)).status, 400);

  // Create library linked to Orbit (finance) and Nova
  const cr = await R('POST', '/libraries', a, {
    name: 'Wealth & Strategy',
    description: 'Money and productivity books',
    theme: 'oak',
    linkedApps: [{ appId: 'finance', note: 'Core finance reading' }, { appId: 'nova' }],
  });
  assert.equal(cr.status, 201);
  const { library, shelf } = cr.json;
  assert.equal(library.theme, 'oak');
  assert.equal(shelf.name, 'Main Shelf');

  // Add second shelf and a book
  const sh2 = (await R('POST', '/shelves', a, { libraryId: library.id, name: 'Currently Reading' })).json.shelf;
  const bkRes = await R('POST', '/books', a, {
    shelfId: sh2.id,
    title: 'The Psychology of Money',
    author: 'Morgan Housel',
    status: 'reading',
    pages: 256,
    currentPage: 120,
    binding: 'leather',
    spineColor: '#1E3A5F',
    accentColor: '#E2C275',
    tags: ['finance', 'habits'],
  });
  assert.equal(bkRes.status, 201);
  const bk = bkRes.json.book;
  assert.equal(bk.libraryId, library.id);

  // One-click linked Pulsar note page
  const noteRes = await R('POST', `/books/${bk.id}/note`, a, {});
  assert.equal(noteRes.status, 201);
  assert.equal(noteRes.json.book.nodeId, noteRes.json.node.id);
  assert.equal(noteRes.json.node.title, 'The Psychology of Money');

  // Cross-app linked query for Orbit (finance) vs Inventory (unlinked)
  const finLinked = await R('GET', '/library/linked?app=finance', a);
  assert.equal(finLinked.status, 200);
  assert.equal(finLinked.json.libraries.length, 1);
  assert.equal(finLinked.json.libraries[0].bookCount, 1);
  assert.equal(finLinked.json.libraries[0].readingCount, 1);
  assert.equal(finLinked.json.libraries[0].previewBooks[0].title, 'The Psychology of Money');
  assert.equal((await R('GET', '/library/linked?app=inventory', a)).json.libraries.length, 0);

  // Isolation: user B cannot view or mutate user A's library/book
  assert.equal((await R('GET', '/library/state', b)).json.libraries.length, 0);
  assert.equal((await R('PATCH', `/libraries/${library.id}`, b, { name: 'Stolen' })).status, 404);
  assert.equal((await R('PATCH', `/books/${bk.id}`, b, { status: 'finished' })).status, 404);
  assert.equal((await R('DELETE', `/libraries/${library.id}`, b)).status, 404);

  // Delete shelf with moveTo preserves books on destination shelf
  const delSh = await R('DELETE', `/shelves/${sh2.id}?moveTo=${shelf.id}`, a);
  assert.equal(delSh.status, 200);
  assert.equal(delSh.json.movedBooks, 1);
  const st = (await R('GET', '/library/state', a)).json;
  assert.equal(st.books.length, 1);
  assert.equal(st.books[0].shelfId, shelf.id);

  // Deleting library cascades its shelves and books, leaving linked Pulsar note page intact
  const delLib = await R('DELETE', `/libraries/${library.id}`, a);
  assert.equal(delLib.status, 200);
  assert.equal(delLib.json.deletedBooks, 1);
  assert.equal((await R('GET', `/nodes/${noteRes.json.node.id}`, a)).status, 200);
});

test('creating a library with multiple shelves and syncing linked Pulsar page title to the book title', async () => {
  const { t, a } = await setup();
  const R = (m, p, body) => t.request(m, B + p, { cookie: a.cookie, body });

  const cr = await R('POST', '/libraries', {
    name: 'Research',
    theme: 'walnut',
    shelves: ['Shelf One', 'Shelf Two', 'Shelf Three'],
  });
  assert.equal(cr.status, 201);
  assert.equal(cr.json.shelves.length, 3);
  assert.deepEqual(cr.json.shelves.map((s) => s.name), ['Shelf One', 'Shelf Two', 'Shelf Three']);

  const page = (await R('POST', '/nodes', { kind: 'page', title: 'Draft Page' })).json.node;
  const bk = (await R('POST', '/books', {
    shelfId: cr.json.shelves[1].id,
    title: 'Deep Work',
    nodeId: page.id,
  })).json.book;
  assert.equal((await R('GET', `/nodes/${page.id}`)).json.node.title, 'Deep Work');

  await R('PATCH', `/books/${bk.id}`, { title: 'Deep Work (Revised)' });
  assert.equal((await R('GET', `/nodes/${page.id}`)).json.node.title, 'Deep Work (Revised)');
});
