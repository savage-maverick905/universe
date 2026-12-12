// Cross-app Linked Pulsar Libraries strip.
// Silently queries /api/apps/pulsar/library/linked?app=<appId> and stays hidden when nothing is linked or Pulsar is unavailable.
import { icon } from '/shared/icons.js';

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null));
  return n;
};

export function linkedLibrariesPanel(appId, { compact = false } = {}) {
  const host = el('section', { class: `pl-strip${compact ? ' compact' : ''}`, hidden: true, 'aria-label': 'Linked Pulsar libraries' });
  if (typeof fetch !== 'function' || !appId) return host;
  fetch(`/api/apps/pulsar/library/linked?app=${encodeURIComponent(appId)}`, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const libs = data?.libraries || [];
      if (!libs.length) return;
      const cards = libs.map((lib) => {
        const books = (lib.previewBooks || []).slice(0, 8);
        const shelf = el('div', { class: `pl-mini-bay t-${lib.theme || 'walnut'}`, 'aria-hidden': 'true' },
          el('div', { class: 'pl-mini-row' },
            ...(books.length
              ? books.map((b) => el('span', {
                  class: 'pl-mini-book',
                  style: `background:${b.spineColor || '#8B2635'};height:${Math.round(((b.height || 184) / 224) * 34) + 12}px;width:${Math.max(8, Math.round(((b.thickness || 38) / 58) * 14))}px`,
                  title: b.title,
                }))
              : [el('span', { class: 'pl-mini-empty' }, 'Empty shelf')])),
          el('div', { class: 'pl-mini-plank' }));
        return el('a', { class: 'pl-card', href: lib.openUrl || `/apps/pulsar/#/library/${lib.id}` },
          shelf,
          el('div', { class: 'pl-card-meta' },
            el('b', {}, lib.name),
            el('small', {}, `${lib.bookCount} ${lib.bookCount === 1 ? 'book' : 'books'} · ${lib.shelfCount} ${lib.shelfCount === 1 ? 'shelf' : 'shelves'}${lib.readingCount ? ` · ${lib.readingCount} reading` : ''}`)),
          el('span', { class: 'pl-card-go', 'aria-hidden': 'true' }, icon('chevright', 16)));
      });
      host.replaceChildren(
        el('div', { class: 'pl-head' },
          el('span', { class: 'pl-title' }, icon('bookshelf', 15), 'Linked Pulsar Libraries'),
          el('a', { class: 'pl-all', href: '/apps/pulsar/#/library' }, 'Open Pulsar')),
        el('div', { class: 'pl-grid' }, ...cards));
      host.hidden = false;
    })
    .catch(() => {});
  return host;
}
