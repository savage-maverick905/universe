// Pulsar Libraries & Bookshelves view (#/library and #/library/<id>).
import { h, toast, S, B, rawApi, byId, loadNodes, goto, dialog, closer, confirmBox, crumb } from '../lib/state.js';
import { icon } from '/shared/icons.js';

const THEMES = [
  { id: 'walnut', label: 'Walnut' },
  { id: 'oak', label: 'Golden Oak' },
  { id: 'mahogany', label: 'Mahogany' },
  { id: 'birch', label: 'Nordic Birch' },
  { id: 'slate', label: 'Obsidian Slate' },
];
const BINDINGS = [
  { id: 'cloth', label: 'Linen cloth' },
  { id: 'leather', label: 'Ribbed leather' },
  { id: 'hardcover', label: 'Hardcover' },
  { id: 'foil', label: 'Gold foil' },
  { id: 'paperback', label: 'Paperback' },
];
const SWATCHES = [
  ['#8B2635', '#F3D299'], ['#1E3A5F', '#E2C275'], ['#2D5A3D', '#E6D5A9'], ['#6B3E26', '#F0CFA0'],
  ['#4A2E5C', '#E4C580'], ['#9B4722', '#F7E0B5'], ['#1F4E5F', '#D9C498'], ['#2B3A42', '#FF9F66'],
  ['#5E2D4C', '#F1C88A'], ['#3B4D2B', '#E9D8A6'], ['#1E293B', '#F8FAFC'], ['#7C2D12', '#FDE68A'],
];
const APP_META = {
  dashboard: { name: 'Dashboard', icon: 'home', url: '/dashboard/' },
  finance: { name: 'Orbit', icon: 'wallet', url: '/apps/finance/' },
  nova: { name: 'Nova', icon: 'target', url: '/apps/nova/' },
  jupiter: { name: 'Jupiter', icon: 'music', url: '/apps/jupiter/' },
  inventory: { name: 'Inventory', icon: 'box', url: '/apps/inventory/' },
};

async function lapi(method, path, body) {
  try { return await rawApi(method, path, body); }
  catch (e) { if (e.status === 401) S.onUnauthorized(); throw e; }
}

const ui = { view: localStorage.getItem('pulsar:libview') || 'shelf', status: 'all', q: '' };

export async function libraryView(activeId, ctx) {
  ctx.setCrumbs([crumb('bookshelf', 'Libraries')]);
  const state = await lapi('GET', '/library/state');
  let curId = activeId || localStorage.getItem('pulsar:lastlib') || state.libraries[0]?.id || null;
  if (curId && !state.libraries.some((l) => l.id === curId)) curId = state.libraries[0]?.id || null;
  if (curId) localStorage.setItem('pulsar:lastlib', curId);

  const reload = (nextId = curId) => libraryView(nextId, ctx);

  const render = () => {
    const lib = state.libraries.find((l) => l.id === curId) || state.libraries[0] || null;
    if (lib) {
      curId = lib.id;
      localStorage.setItem('pulsar:lastlib', lib.id);
      ctx.setCrumbs([crumb('bookshelf', 'Libraries', '#/library'), { label: lib.name }]);
    } else {
      ctx.setCrumbs([crumb('bookshelf', 'Libraries')]);
    }
    ctx.setActions([
      h('button', { class: 'btn small', type: 'button', onclick: () => librarySheet(null) }, icon('plus', 15), 'New library'),
    ]);

    const libShelves = lib ? state.shelves.filter((s) => s.libraryId === lib.id) : [];
    const libBooks = lib ? state.books.filter((b) => b.libraryId === lib.id) : [];
    const needle = ui.q.trim().toLowerCase();
    const matches = (bk) => {
      if (ui.status !== 'all' && bk.status !== ui.status) return false;
      if (!needle) return true;
      return `${bk.title} ${bk.author || ''} ${(bk.tags || []).join(' ')} ${bk.summary || ''}`.toLowerCase().includes(needle);
    };

    const tabs = state.libraries.length ? h('div', { class: 'lib-tabs', role: 'tablist', 'aria-label': 'Your libraries' },
      ...state.libraries.map((l) => {
        const count = state.books.filter((b) => b.libraryId === l.id).length;
        const shCount = state.shelves.filter((s) => s.libraryId === l.id).length;
        return h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(l.id === lib?.id),
          class: `lib-tab${l.id === lib?.id ? ' on' : ''}`,
          onclick: () => { curId = l.id; goto(`#/library/${l.id}`); render(); },
        },
          h('span', { class: `lib-swatch t-${l.theme || 'walnut'}`, 'aria-hidden': 'true' }),
          h('span', { class: 'lib-tab-meta' }, h('b', {}, l.name), h('small', {}, `${shCount} ${shCount === 1 ? 'shelf' : 'shelves'} · ${count} ${count === 1 ? 'book' : 'books'}`)));
      }),
      h('button', { type: 'button', class: 'lib-tab', onclick: () => librarySheet(null) }, icon('plus', 16), h('span', { class: 'lib-tab-meta' }, h('b', {}, 'New library'), h('small', {}, 'Create space'))),
    ) : null;

    if (!lib) {
      ctx.main(h('div', { class: 'lib-page' },
        h('div', { class: 'lib-head' }, h('div', {}, h('h1', {}, icon('bookshelf', 26), 'Libraries'), h('p', { class: 'sub' }, 'Organise books onto realistic wooden shelves, attach Pulsar notes, and link libraries to your Universe apps.'))),
        h('div', { class: 'empty', style: 'padding:2.5rem 1.5rem' },
          icon('bookshelf', 36),
          h('b', {}, 'Build your first library'),
          h('p', { class: 'sub' }, 'Create separate libraries for study, fiction, work or faith — each with its own wood finish, shelves, and Universe app links.'),
          h('button', { class: 'btn', onclick: () => librarySheet(null) }, icon('plus', 16), 'Create library')),
      ));
      return;
    }

    const linksRow = h('div', { class: 'lib-app-links' },
      ...(lib.linkedApps || []).map((lk) => {
        const am = APP_META[lk.appId];
        if (!am) return null;
        return h('a', { class: 'lib-app-pill', href: am.url, target: '_blank', rel: 'noopener', title: lk.note ? `${am.name}: ${lk.note}` : `Open ${am.name}` },
          icon(am.icon, 13), am.name, lk.note ? ` · ${lk.note}` : '', icon('external', 11));
      }),
      h('button', { type: 'button', class: 'lib-app-pill add', onclick: () => librarySheet(lib, true) }, icon('link', 13), (lib.linkedApps || []).length ? 'Manage app links' : 'Link to Universe apps'),
    );

    const banner = h('section', { class: 'lib-banner' },
      h('div', { class: 'lib-banner-info' },
        h('h2', {}, h('span', { class: `lib-swatch t-${lib.theme || 'walnut'}`, style: 'height:20px;width:12px' }), lib.name),
        lib.description ? h('p', {}, lib.description) : h('p', {}, `${libShelves.length} ${libShelves.length === 1 ? 'shelf' : 'shelves'} · ${libBooks.length} ${libBooks.length === 1 ? 'book' : 'books'} · ${libBooks.filter((b) => b.status === 'reading').length} reading now`),
        linksRow),
      h('div', { class: 'row tight' },
        h('button', { class: 'btn small', type: 'button', onclick: () => bookSheet(null, libShelves[0]?.id || null) }, icon('plus', 15), 'Add book'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => shelfSheet(null, lib.id) }, icon('layers', 15), 'Add shelf'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => librarySheet(lib) }, icon('settings', 15), 'Edit')),
    );

    const searchInput = h('input', {
      type: 'search',
      placeholder: 'Search titles, authors, tags…',
      value: ui.q,
      'aria-label': 'Search books',
      oninput: (e) => { ui.q = e.target.value; paintShelves(); },
    });
    const toolbar = h('div', { class: 'lib-toolbar' },
      h('div', { class: 'lib-search' }, icon('search', 16), searchInput),
      h('div', { class: 'lib-seg', role: 'group', 'aria-label': 'Filter status' },
        ...[['all', 'All'], ['reading', 'Reading'], ['unread', 'Unread'], ['finished', 'Finished']].map(([k, lbl]) =>
          h('button', { type: 'button', class: ui.status === k ? 'on' : '', onclick: () => { ui.status = k; render(); } }, lbl))),
      h('div', { class: 'lib-seg', role: 'group', 'aria-label': 'View style' },
        h('button', { type: 'button', class: ui.view === 'shelf' ? 'on' : '', onclick: () => { ui.view = 'shelf'; localStorage.setItem('pulsar:libview', 'shelf'); render(); } }, icon('bookshelf', 14), 'Shelf'),
        h('button', { type: 'button', class: ui.view === 'cover' ? 'on' : '', onclick: () => { ui.view = 'cover'; localStorage.setItem('pulsar:libview', 'cover'); render(); } }, icon('grid', 14), 'Covers')),
    );

    const shelvesHost = h('div', { class: `bookcase t-${lib.theme || 'walnut'}` });

    const spineEl = (bk, lean = false) => {
      const pct = bk.pages > 0 ? Math.min(100, Math.round(((bk.currentPage || 0) / bk.pages) * 100)) : 0;
      return h('button', {
        type: 'button',
        class: `book-spine b-${bk.binding || 'cloth'}${lean ? ' lean' : ''}`,
        style: `--sp-bg:${bk.spineColor || '#8B2635'};--sp-fg:${bk.accentColor || '#F3D299'};--sp-h:${bk.height || 184}px;--sp-w:${bk.thickness || 40}px`,
        title: `${bk.title}${bk.author ? ` — ${bk.author}` : ''}${pct ? ` (${pct}%)` : ''}`,
        onclick: () => inspectBook(bk),
      },
        bk.status === 'reading' ? h('span', { class: 'spine-ribbon', 'aria-hidden': 'true' }) : null,
        h('span', { class: 'spine-text' },
          h('span', { class: 'spine-title' }, bk.title),
          bk.author && (bk.thickness || 40) >= 34 ? h('span', { class: 'spine-author' }, bk.author) : null),
        bk.status === 'finished' ? h('span', { class: 'spine-done', 'aria-hidden': 'true' }) : pct > 0 ? h('span', { class: 'spine-prog', 'aria-hidden': 'true' }, h('i', { style: `width:${pct}%` })) : null);
    };

    const coverEl = (bk) => {
      const pct = bk.pages > 0 ? Math.min(100, Math.round(((bk.currentPage || 0) / bk.pages) * 100)) : bk.status === 'finished' ? 100 : 0;
      return h('button', { type: 'button', class: 'cover-card', onclick: () => inspectBook(bk) },
        h('div', { class: 'cover-art', style: `--sp-bg:${bk.spineColor || '#8B2635'};--sp-fg:${bk.accentColor || '#F3D299'}` },
          bk.coverUrl ? h('img', { src: bk.coverUrl, alt: bk.title, loading: 'lazy' }) : [h('span', { class: 'cover-ttl' }, bk.title), bk.author ? h('span', { class: 'cover-auth' }, bk.author) : null]),
        h('div', { class: 'cover-meta' },
          h('b', {}, bk.title),
          h('small', {}, bk.author || (bk.status === 'finished' ? 'Finished' : bk.status === 'reading' ? 'Reading' : 'Unread')),
          pct > 0 ? h('div', { class: 'cover-bar' }, h('i', { style: `width:${pct}%` })) : null));
    };

    function paintShelves() {
      if (!libShelves.length) {
        shelvesHost.replaceChildren(h('div', { class: 'empty' },
          h('b', {}, 'No shelves in this library yet'),
          h('p', { class: 'sub' }, 'Add a shelf to start placing books.'),
          h('button', { class: 'btn small', onclick: () => shelfSheet(null, lib.id) }, icon('plus', 15), 'Add shelf')));
        return;
      }
      shelvesHost.replaceChildren(...libShelves.map((sh) => {
        const allOnShelf = state.books.filter((b) => b.shelfId === sh.id);
        const shown = allOnShelf.filter(matches);
        const body = ui.view === 'cover'
          ? h('div', { class: 'covers-grid' },
              ...(shown.length ? shown.map(coverEl) : [h('p', { class: 'sub', style: 'grid-column:1/-1;margin:.6rem 0;color:rgba(255,244,226,.6)' }, allOnShelf.length ? 'No books match your filter on this shelf.' : 'This shelf is empty. Add your first book.')]))
          : [
              h('div', { class: 'shelf-bay' },
                h('div', { class: 'shelf-row' },
                  ...shown.map((bk, idx) => spineEl(bk, shown.length >= 3 && idx === shown.length - 1 && shown.length < 10)),
                  h('button', { type: 'button', class: 'book-add-slot', title: `Add book to ${sh.name}`, onclick: () => bookSheet(null, sh.id) }, icon('plus', 16), h('span', {}, 'Add book')))),
              h('div', { class: 'shelf-plank', 'aria-hidden': 'true' }),
            ];
        return h('section', { class: 'shelf-unit' },
          h('div', { class: 'shelf-top' },
            h('div', { class: 'shelf-top-title' }, h('h3', {}, sh.name), h('small', {}, `${allOnShelf.length} ${allOnShelf.length === 1 ? 'book' : 'books'}${sh.description ? ` · ${sh.description}` : ''}`)),
            h('div', { class: 'shelf-actions' },
              h('button', { type: 'button', title: 'Add book to this shelf', onclick: () => bookSheet(null, sh.id) }, icon('plus', 14), 'Book'),
              h('button', { type: 'button', title: 'Edit shelf', 'aria-label': `Edit ${sh.name}`, onclick: () => shelfSheet(sh, lib.id) }, icon('pencil', 14)))),
          body);
      }));
    }
    paintShelves();
    ctx.main(h('div', { class: 'lib-page' }, tabs, banner, toolbar, shelvesHost));
  };

  function librarySheet(existing, focusLinks = false) {
    const name = h('input', { type: 'text', maxlength: 80, required: '', value: existing?.name || '', placeholder: 'e.g. Study Library, Finance & Business, Fiction' });
    const desc = h('input', { type: 'text', maxlength: 300, value: existing?.description || '', placeholder: 'What belongs in this library?' });
    let theme = existing?.theme || 'walnut';
    const linked = new Map((existing?.linkedApps || []).map((x) => [x.appId, x.note || '']));
    const err = h('p', { class: 'err', role: 'alert' });

    const themeRow = h('div', { class: 'row', style: 'gap:.45rem;margin-top:.35rem' });
    const paintThemes = () => themeRow.replaceChildren(...THEMES.map((t) =>
      h('button', {
        type: 'button',
        class: `lib-tab${theme === t.id ? ' on' : ''}`,
        style: 'padding:.42rem .72rem',
        onclick: () => { theme = t.id; paintThemes(); },
      }, h('span', { class: `lib-swatch t-${t.id}`, style: 'width:12px;height:18px' }), t.label)));
    paintThemes();

    const linksGrid = h('div', { class: 'bk-link-grid' });
    const paintLinks = () => linksGrid.replaceChildren(...Object.entries(APP_META).map(([id, m]) => {
      const on = linked.has(id);
      return h('button', {
        type: 'button',
        class: `bk-link-chip${on ? ' on' : ''}`,
        onclick: () => { if (linked.has(id)) linked.delete(id); else linked.set(id, ''); paintLinks(); },
      }, icon(on ? 'check' : m.icon, 16), h('span', {}, m.name));
    }));
    paintLinks();

    const save = h('button', { class: 'btn', type: 'submit' }, existing ? 'Save library' : 'Create library');
    const delBtn = existing ? h('button', {
      type: 'button',
      class: 'btn ghost danger',
      onclick: async () => {
        if (!await confirmBox(`Delete "${existing.name}"?`, 'All shelves and books inside this library will be removed. Linked Pulsar note pages are kept.', 'Delete library')) return;
        await lapi('DELETE', `/libraries/${existing.id}`);
        d.close();
        toast('Library deleted');
        reload(null);
      },
    }, 'Delete') : null;

    const d = dialog(existing ? 'Edit library' : 'New library',
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = ''; save.disabled = true;
          const linkedApps = [...linked.entries()].map(([appId, note]) => ({ appId, note }));
          try {
            if (existing) {
              await lapi('PATCH', `/libraries/${existing.id}`, { name: name.value, description: desc.value, theme, linkedApps });
              d.close(); toast('Library updated'); reload(existing.id);
            } else {
              const r = await lapi('POST', '/libraries', { name: name.value, description: desc.value, theme, linkedApps });
              d.close(); toast('Library created'); reload(r.library.id);
            }
          } catch (x) { err.textContent = x.message; save.disabled = false; }
        },
      },
        h('label', {}, 'Library name', name),
        h('label', {}, 'Description (optional)', desc),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Wood & shelf finish'), themeRow),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Link to other Universe apps (shows a live shelf shortcut inside those apps)'), linksGrid),
        err,
        h('div', { class: 'actions row' }, closer('Cancel'), delBtn, save)));
    setTimeout(() => (focusLinks ? linksGrid.querySelector('button') : name)?.focus(), 40);
  }

  function shelfSheet(existing, libraryId) {
    const name = h('input', { type: 'text', maxlength: 80, required: '', value: existing?.name || '', placeholder: 'e.g. Currently Reading, Investing, Textbooks' });
    const desc = h('input', { type: 'text', maxlength: 240, value: existing?.description || '', placeholder: 'Optional shelf label or subtitle' });
    const libSel = h('select', { 'data-sheet': '', 'aria-label': 'Library' }, state.libraries.map((l) => h('option', { value: l.id }, l.name)));
    libSel.value = existing?.libraryId || libraryId;
    const err = h('p', { class: 'err', role: 'alert' });
    const save = h('button', { class: 'btn', type: 'submit' }, existing ? 'Save shelf' : 'Create shelf');
    const delBtn = existing ? h('button', {
      type: 'button',
      class: 'btn ghost danger',
      onclick: async () => {
        const other = state.shelves.find((s) => s.id !== existing.id && s.libraryId === existing.libraryId);
        const msg = other ? `Books on "${existing.name}" will be moved to "${other.name}".` : `All books on "${existing.name}" will be removed.`;
        if (!await confirmBox(`Delete shelf "${existing.name}"?`, msg, 'Delete shelf')) return;
        await lapi('DELETE', `/shelves/${existing.id}${other ? `?moveTo=${encodeURIComponent(other.id)}` : ''}`);
        d.close(); toast('Shelf deleted'); reload(curId);
      },
    }, 'Delete') : null;

    const d = dialog(existing ? 'Edit shelf' : 'New shelf',
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = ''; save.disabled = true;
          try {
            if (existing) await lapi('PATCH', `/shelves/${existing.id}`, { name: name.value, description: desc.value, libraryId: libSel.value });
            else await lapi('POST', '/shelves', { libraryId: libSel.value, name: name.value, description: desc.value });
            d.close(); toast(existing ? 'Shelf updated' : 'Shelf added'); reload(libSel.value);
          } catch (x) { err.textContent = x.message; save.disabled = false; }
        },
      },
        h('label', {}, 'Shelf name', name),
        h('label', {}, 'Subtitle (optional)', desc),
        state.libraries.length > 1 ? h('label', {}, 'Library', libSel) : null,
        err,
        h('div', { class: 'actions row' }, closer('Cancel'), delBtn, save)));
    setTimeout(() => name.focus(), 40);
  }

  function inspectBook(bk) {
    let status = bk.status || 'unread';
    let rating = bk.rating || 0;
    const curPage = h('input', { type: 'number', min: 0, max: bk.pages || 50000, value: bk.currentPage || 0, style: 'max-width:7rem' });
    const sh = state.shelves.find((s) => s.id === bk.shelfId);
    const linkedNode = bk.nodeId ? byId(bk.nodeId) : null;
    const pct = bk.pages > 0 ? Math.min(100, Math.round(((bk.currentPage || 0) / bk.pages) * 100)) : 0;

    const stars = h('div', { class: 'bk-stars', 'aria-label': 'Rating' });
    const paintStars = () => stars.replaceChildren(...[1, 2, 3, 4, 5].map((n) =>
      h('button', {
        type: 'button',
        class: n <= rating ? 'on' : '',
        'aria-label': `${n} stars`,
        onclick: async () => { rating = rating === n ? 0 : n; paintStars(); await lapi('PATCH', `/books/${bk.id}`, { rating }); bk.rating = rating; },
      }, icon('star', 18))));
    paintStars();

    const statusSeg = h('div', { class: 'lib-seg' });
    const paintStatus = () => statusSeg.replaceChildren(...[['unread', 'Unread'], ['reading', 'Reading'], ['finished', 'Finished']].map(([k, l]) =>
      h('button', {
        type: 'button',
        class: status === k ? 'on' : '',
        onclick: async () => {
          status = k; paintStatus();
          const patch = { status };
          if (k === 'finished' && bk.pages > 0) { patch.currentPage = bk.pages; curPage.value = bk.pages; }
          await lapi('PATCH', `/books/${bk.id}`, patch);
          Object.assign(bk, patch);
          render();
        },
      }, l)));
    paintStatus();

    const noteArea = h('div', { class: 'row', style: 'margin-top:.6rem;flex-wrap:wrap;gap:.5rem' },
      linkedNode
        ? h('button', { type: 'button', class: 'btn small', onclick: () => { d.close(); goto(`#/p/${linkedNode.id}`); } }, icon('file', 15), `Open notes: ${linkedNode.title || 'Untitled'}`)
        : h('button', {
            type: 'button',
            class: 'btn small',
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                const r = await lapi('POST', `/books/${bk.id}/note`, {});
                await loadNodes().catch(() => {});
                window.dispatchEvent(new Event('pulsar:tree'));
                d.close();
                toast('Created linked Pulsar notes page');
                goto(`#/p/${r.node.id}`);
              } catch (x) { toast(x.message); e.currentTarget.disabled = false; }
            },
          }, icon('file', 15), 'Create Pulsar notes page'),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => { d.close(); bookSheet(bk, bk.shelfId); } }, icon('pencil', 15), 'Edit / move book'),
    );

    const d = dialog(bk.title,
      h('div', { class: 'bk-preview' },
        h('div', { class: 'bk-mini-cover', style: `background:${bk.spineColor || '#8B2635'};color:${bk.accentColor || '#F3D299'}` },
          bk.coverUrl ? h('img', { src: bk.coverUrl, alt: bk.title }) : h('b', {}, bk.title)),
        h('div', { style: 'min-width:0;flex:1' },
          h('b', { style: 'display:block;font-size:1rem' }, bk.title),
          bk.author ? h('div', { class: 'sub', style: 'margin:.1rem 0 .35rem' }, `by ${bk.author}`) : null,
          h('div', { class: 'sub', style: 'margin:0 0 .35rem' }, `${sh ? sh.name : 'Shelf'}${bk.pages ? ` · ${bk.currentPage || 0} / ${bk.pages} pages (${pct}%)` : ''}`),
          stars)),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Reading status'), h('div', { style: 'margin-top:.35rem' }, statusSeg)),
      bk.pages > 0 ? h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Current page'),
        h('div', { class: 'row', style: 'margin-top:.3rem;align-items:center' }, curPage, h('span', { class: 'sub', style: 'margin:0' }, `of ${bk.pages}`),
          h('button', {
            type: 'button',
            class: 'btn ghost small',
            onclick: async () => {
              const p = Math.max(0, Math.min(bk.pages, parseInt(curPage.value, 10) || 0));
              const nextStatus = p >= bk.pages ? 'finished' : p > 0 ? 'reading' : status;
              await lapi('PATCH', `/books/${bk.id}`, { currentPage: p, status: nextStatus });
              bk.currentPage = p; bk.status = nextStatus; status = nextStatus; paintStatus(); render(); toast('Progress saved');
            },
          }, 'Update'))) : null,
      bk.summary ? h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Notes / summary'), h('p', { style: 'margin:.3rem 0 0;color:var(--dim);font-size:.88rem;white-space:pre-wrap' }, bk.summary)) : null,
      bk.tags?.length ? h('div', { class: 'chips', style: 'margin-top:.7rem' }, bk.tags.map((t) => h('span', {}, `#${t}`))) : null,
      noteArea,
      h('div', { class: 'actions row' }, closer('Done')));
  }

  function bookSheet(existing, defaultShelfId) {
    if (!state.shelves.length) {
      toast('Create a shelf first');
      return shelfSheet(null, curId);
    }
    const shelfOpts = state.shelves.map((sh) => {
      const l = state.libraries.find((x) => x.id === sh.libraryId);
      return h('option', { value: sh.id }, l ? `${l.name} › ${sh.name}` : sh.name);
    });
    const shelfSel = h('select', { 'data-sheet': '', 'aria-label': 'Shelf' }, shelfOpts);
    shelfSel.value = existing?.shelfId || defaultShelfId || state.shelves[0].id;

    const title = h('input', { type: 'text', maxlength: 160, required: '', value: existing?.title || '', placeholder: 'Book title' });
    const author = h('input', { type: 'text', maxlength: 120, value: existing?.author || '', placeholder: 'Author name' });
    const pages = h('input', { type: 'number', min: 0, max: 50000, value: existing?.pages || '', placeholder: 'e.g. 320' });
    const currentPage = h('input', { type: 'number', min: 0, max: 50000, value: existing?.currentPage || '', placeholder: '0' });
    const statusSel = h('select', { 'aria-label': 'Status' }, [['unread', 'Unread'], ['reading', 'Reading'], ['finished', 'Finished']].map(([v, l]) => h('option', { value: v }, l)));
    statusSel.value = existing?.status || 'unread';
    const bindSel = h('select', { 'aria-label': 'Binding style' }, BINDINGS.map((b) => h('option', { value: b.id }, b.label)));
    bindSel.value = existing?.binding || 'cloth';

    const nodeOpts = [h('option', { value: '' }, 'None'), ...S.nodes.filter((n) => !n.trashedAt && !n.journalDate && n.kind !== 'entry').map((n) => h('option', { value: n.id }, n.title || 'Untitled'))];
    const nodeSel = h('select', { 'data-sheet': '', 'aria-label': 'Linked Pulsar page' }, nodeOpts);
    nodeSel.value = existing?.nodeId || '';

    const tags = h('input', { type: 'text', value: (existing?.tags || []).join(' '), placeholder: 'space-separated tags' });
    const summary = h('textarea', { rows: 2, maxlength: 2000, placeholder: 'Short synopsis or why you want to read it…' }, existing?.summary || '');

    let spineColor = existing?.spineColor || SWATCHES[Math.floor(Math.random() * SWATCHES.length)][0];
    let accentColor = existing?.accentColor || SWATCHES.find((s) => s[0] === spineColor)?.[1] || '#F3D299';
    let coverUrl = existing?.coverUrl || '';

    const swRow = h('div', { class: 'bk-swatches' });
    const paintSw = () => swRow.replaceChildren(...SWATCHES.map(([bg, fg]) =>
      h('button', {
        type: 'button',
        class: `bk-sw${spineColor.toLowerCase() === bg.toLowerCase() ? ' on' : ''}`,
        style: `background:${bg}`,
        'aria-label': `Spine color ${bg}`,
        onclick: () => { spineColor = bg; accentColor = fg; paintSw(); },
      })));
    paintSw();

    const coverStatus = h('span', { class: 'sub', style: 'margin:0' }, coverUrl ? 'Cover image attached' : 'Optional cover image (used in Covers view)');
    const coverBtn = h('button', {
      type: 'button',
      class: 'btn ghost small',
      onclick: () => {
        const inp = h('input', { type: 'file', accept: 'image/*' });
        inp.onchange = async () => {
          const f = inp.files?.[0]; if (!f) return;
          coverStatus.textContent = 'Uploading…';
          try {
            const r = await fetch(`${B}/assets/image`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': f.type || 'image/jpeg', 'X-File-Name': encodeURIComponent(f.name) }, body: await f.arrayBuffer() });
            const j = await r.json();
            if (!r.ok) throw new Error(j.error || 'Upload failed');
            coverUrl = j.asset?.src || j.src || '';
            coverStatus.textContent = 'Cover uploaded!';
          } catch (x) { coverStatus.textContent = x.message; }
        };
        inp.click();
      },
    }, icon('image', 15), coverUrl ? 'Replace cover' : 'Upload cover');

    const err = h('p', { class: 'err', role: 'alert' });
    const save = h('button', { class: 'btn', type: 'submit' }, existing ? 'Save book' : 'Place on shelf');
    const delBtn = existing ? h('button', {
      type: 'button',
      class: 'btn ghost danger',
      onclick: async () => {
        if (!await confirmBox(`Remove "${existing.title}"?`, 'This removes the book from your shelf. Any linked Pulsar page stays intact.', 'Remove book')) return;
        await lapi('DELETE', `/books/${existing.id}`);
        d.close(); toast('Book removed'); reload(curId);
      },
    }, 'Delete') : null;

    const d = dialog(existing ? 'Edit book' : 'Add a book',
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = ''; save.disabled = true;
          const payload = {
            shelfId: shelfSel.value,
            title: title.value,
            author: author.value,
            status: statusSel.value,
            pages: parseInt(pages.value, 10) || 0,
            currentPage: parseInt(currentPage.value, 10) || 0,
            spineColor,
            accentColor,
            binding: bindSel.value,
            coverUrl,
            summary: summary.value,
            tags: tags.value.split(/[\s,]+/).filter(Boolean),
            nodeId: nodeSel.value || null,
          };
          try {
            if (existing) await lapi('PATCH', `/books/${existing.id}`, payload);
            else await lapi('POST', '/books', payload);
            const targetShelf = state.shelves.find((s) => s.id === shelfSel.value);
            d.close(); toast(existing ? 'Book saved' : 'Book placed on shelf'); reload(targetShelf?.libraryId || curId);
          } catch (x) { err.textContent = x.message; save.disabled = false; }
        },
      },
        h('label', {}, 'Title', title),
        h('label', {}, 'Author', author),
        h('label', {}, 'Shelf', shelfSel),
        h('div', { class: 'row', style: 'gap:.6rem' }, h('label', { style: 'flex:1' }, 'Total pages', pages), h('label', { style: 'flex:1' }, 'Current page', currentPage)),
        h('label', {}, 'Status', statusSel),
        h('label', {}, 'Binding style', bindSel),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Book spine color'), swRow),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Cover artwork'), h('div', { class: 'row', style: 'margin-top:.3rem;align-items:center' }, coverBtn, coverStatus)),
        h('label', {}, 'Linked Pulsar page (optional)', nodeSel),
        h('label', {}, 'Tags', tags),
        h('label', {}, 'Summary / notes', summary),
        err,
        h('div', { class: 'actions row' }, closer('Cancel'), delBtn, save)));
    setTimeout(() => title.focus(), 40);
  }

  render();
}
