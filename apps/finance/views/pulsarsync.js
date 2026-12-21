// Settings panel: Pulsar Library Auto-Sync. Off until you turn it on. Orbit writes a monthly statement and a refreshed financial update into a
// Pulsar library you choose (or one it creates for you). It only ever runs while Orbit is unlocked with your PIN, and it updates the same
// pages in place instead of making copies. All the writing happens on the server; this panel only configures it and shows the last result.
import { h, api, toast } from '../lib/api.js';
import { field, select, confirmSheet } from '../lib/forms.js';
import { icon } from '/shared/icons.js';

const WHEN = (iso) => { try { return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso; } };
const STATUS_TEXT = { never: 'Not synced yet', ok: 'Synced', unchanged: 'Up to date', skipped: 'Skipped', unavailable: 'Pulsar unavailable', forbidden: 'No permission', not_configured: 'Needs setup', error: 'Error' };

export async function pulsarSyncPanel() {
  const box = h('section', { class: 'panel pulsar-panel' });
  const load = async () => { try { return await api('GET', '/pulsar-sync'); } catch (e) { if (e.offline) return null; throw e; } };
  async function draw() {
    const st = await load();
    if (!st) { box.replaceChildren(h('h2', {}, 'Pulsar Library Auto-Sync'), h('p', { class: 'sub' }, 'You are offline. Connect to change these settings.')); return; }
    const { config: c, pulsar, libraries } = st;
    if (!pulsar.available) { box.replaceChildren(h('h2', {}, 'Pulsar Library Auto-Sync'), h('p', { class: 'sub' }, 'Keep a monthly statement and a financial update for Orbit in a Pulsar library.'), h('p', { class: 'bulk-warn', role: 'status' }, pulsar.message)); return; }
    const lib = libraries.find((l) => l.id === c.libraryId) || null, shelves = lib?.shelves || [];
    const libSel = select([{ value: '', label: libraries.length ? 'Choose a library…' : 'No libraries yet' }, ...libraries.map((l) => ({ value: l.id, label: `${l.name}${l.linked ? ' · linked to Orbit' : ''}` }))], c.libraryId || '', { 'aria-label': 'Pulsar library', 'data-sheet': '' });
    const shelfOpts = [{ value: '', label: 'First available shelf' }, ...shelves.map((x) => ({ value: x.id, label: x.name }))];
    const stSel = select(shelfOpts, c.statementShelfId || '', { 'aria-label': 'Shelf for monthly statements', 'data-sheet': '' }), upSel = select(shelfOpts, c.snapshotShelfId || '', { 'aria-label': 'Shelf for financial updates', 'data-sheet': '' });
    const mk = (key, label, hint) => { const cb = h('input', { type: 'checkbox', role: 'switch', checked: c[key] ? '' : null, 'aria-label': label }); cb.addEventListener('change', () => save({ [key]: cb.checked })); return h('label', { class: 'toggle-row sync-opt' }, cb, h('span', {}, h('b', {}, label), h('small', {}, hint))); };
    const save = async (patch) => { try { await api('PUT', '/pulsar-sync/config', patch); toast('Saved'); } catch (x) { toast(x.message); } await draw(); };
    libSel.addEventListener('change', () => save({ libraryId: libSel.value || null }));
    stSel.addEventListener('change', () => save({ statementShelfId: stSel.value || null })); upSel.addEventListener('change', () => save({ snapshotShelfId: upSel.value || null }));
    const on = h('input', { type: 'checkbox', role: 'switch', checked: c.enabled ? '' : null, 'aria-label': 'Sync automatically' });
    on.addEventListener('change', () => save({ enabled: on.checked }));
    const run = h('button', { class: 'btn small', type: 'button', disabled: c.libraryId ? null : '' }, icon('refresh', 16), 'Sync now');
    run.addEventListener('click', async () => { run.disabled = true; run.textContent = 'Syncing…'; try { const r = await api('POST', '/pulsar-sync/run', {}); toast(r.message); } catch (x) { toast(x.message); } await draw(); });
    const make = h('button', { class: 'btn small ghost', type: 'button', onclick: () => confirmSheet({ title: 'Create an Orbit library?', message: 'Makes a Pulsar library called "Orbit", already linked to Orbit, with shelves "Monthly Statements" and "Financial Updates".', confirmLabel: 'Create', onConfirm: async () => { await api('POST', '/pulsar-sync/library', {}); toast('Library created'); await draw(); } }) }, 'Create an Orbit library');
    const last = c.lastStatus === 'never' ? 'Not synced yet.' : `${STATUS_TEXT[c.lastStatus] || c.lastStatus}${c.lastSyncedAt ? ` · last synced ${WHEN(c.lastSyncedAt)}` : ''}${c.lastMessage ? `. ${c.lastMessage}` : ''}`;
    box.replaceChildren(h('h2', {}, 'Pulsar Library Auto-Sync'),
      h('p', { class: 'sub' }, 'Keeps a monthly statement and a financial update for Orbit as pages in a Pulsar library. It runs only while Orbit is unlocked with your PIN, and updates the same pages each time instead of adding copies. Off by default.'),
      h('label', { class: 'toggle-row' }, on, h('span', {}, h('b', {}, 'Sync automatically'), h('small', {}, 'After you unlock Orbit, and when you export a statement'))),
      field('Library', libSel), h('div', { class: 'row' }, make), shelves.length ? h('div', { class: 'two' }, field('Statements shelf', stSel), field('Updates shelf', upSel)) : null,
      h('p', { class: 'bulk-sum' }, 'What to sync'),
      mk('statements', 'Monthly statements', 'Income, spending, categories, account balances and net cashflow for last month'),
      mk('snapshots', 'Financial updates', 'Set Asides, debts and the monthly loan limit, and budgets, refreshed in place'),
      h('div', { class: 'row' }, run), h('p', { class: `fine sync-status ${c.lastStatus}`, role: 'status' }, last),
      h('p', { class: 'fine' }, 'Pages you trash, or books you remove, stay gone on automatic syncs. "Sync now" brings them back once.'));
  }
  await draw(); return box;
}
