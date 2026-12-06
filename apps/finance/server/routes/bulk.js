// Catching up: add many transactions in one go, and spot the stretches where nothing was recorded.
// Every row goes through the SAME validation as adding one at a time (txn.build / txn.insertTx), so no rule can be bypassed.
// The preview (dryRun) is advice; confirm re-parses and re-checks everything. Saving is all-or-nothing: one storage transaction,
// so on Vercel one GitHub commit, and a retry with the same batchId can never add anything twice.
import { createHash } from 'node:crypto';
import { v, allowKeys } from '../../../../shared/validate.js';
import { HttpError, badRequest } from '../../../../shared/errors.js';
import { todayIn, addDays } from '../dates.js';
import { byId, pathOf } from '../categories.js';
import { suggest } from '../smart.js';

export const BULK_MAX = 500;
const ROW_KEYS = ['date', 'type', 'amount', 'description', 'counterparty', 'categoryId', 'accountId', 'notes', 'tags'];
const TOP = ['rows', 'accountId', 'batchId', 'confirm', 'dryRun', 'source'];
const sig = (a, d, m, t, desc) => createHash('sha1').update([a, d, m, t, String(desc || '').toLowerCase().replace(/\s+/g, ' ').trim()].join('|')).digest('hex');

export function bulkRoutes({ router, s, store, txn, guard, P }) {
  const { col, all, storage } = store;
  const use = (h, o) => guard('finance.access', h, o);

  // Validates every row against the user's real accounts and categories. Never throws for a bad row: the problem is attached to it.
  async function prepare(user, b) {
    if (!Array.isArray(b.rows) || !b.rows.length) throw badRequest('Add at least one row', 'validation_error');
    if (b.rows.length > BULK_MAX) throw badRequest(`Add at most ${BULK_MAX} transactions at a time. Split them into two batches.`, 'too_many_rows');
    const ctx = await txn.context(user.id), txns = await all(col.txns, user.id), cm = byId(ctx.cats);
    const seen = new Map(txns.filter((t) => t.status !== 'voided').map((t) => [sig(t.accountId, t.localDate, t.amountMinor, t.type, t.description), null]));
    const rows = b.rows.map((r, i) => {
      const out = { row: i + 1, errors: [], raw: null, doc: null };
      try {
        v.object(r, `Row ${i + 1}`); allowKeys(r, ROW_KEYS);
        const type = r.type ?? 'expense';
        if (!['income', 'expense'].includes(type)) throw badRequest('Only income and expenses can be added in bulk. Add transfers one at a time.', 'validation_error');
        const text = (x) => (x == null ? '' : String(x));
        out.raw = { type, accountId: r.accountId || b.accountId, amount: text(r.amount).trim(), date: r.date || undefined, description: text(r.description), counterparty: text(r.counterparty), notes: text(r.notes), tags: Array.isArray(r.tags) ? r.tags : [], categoryId: r.categoryId || null };
        if (!r.date) throw badRequest('Choose a date', 'invalid_date');
        if (!out.raw.amount) throw badRequest('Enter an amount', 'invalid_amount');
        out.doc = txn.build(ctx, out.raw);
        const k = sig(out.doc.accountId, out.doc.localDate, out.doc.amountMinor, out.doc.type, out.doc.description);
        if (seen.has(k)) { const first = seen.get(k); if (first == null) out.duplicate = 'existing'; else { out.duplicate = 'batch'; out.duplicateOfRow = first; } } // already recorded, or an earlier row of this batch
        else seen.set(k, i + 1);
        if (!out.doc.categoryId && out.doc.description) {
          const sg = suggest(txns, out.doc.description, type), c = sg?.categoryId && cm.get(sg.categoryId);
          if (c && !c.archived && c.kind === type) out.suggestion = { categoryId: c.id, categoryPath: pathOf(cm, c.id) };
        }
      } catch (e) { if (!(e instanceof HttpError)) throw e; out.errors.push(e.message); }
      return out;
    });
    return { rows, ctx };
  }

  router.add('POST', `${P}/transactions/bulk`, use(async ({ user, body }) => {
    const b = allowKeys(v.object(body), TOP), source = b.source === undefined ? 'bulk' : v.enum(b.source, 'source', ['bulk', 'statement']), { rows, ctx } = await prepare(user, b);
    const bad = rows.filter((r) => r.errors.length), good = rows.filter((r) => !r.errors.length);

    if (b.dryRun || b.confirm !== true) {
      const totals = {}; // money is added up here, in integer minor units, never in the browser
      for (const r of good) { const t = (totals[r.doc.currency] ||= { income: 0, expense: 0 }); t[r.doc.type] += r.doc.amountMinor; }
      return {
        applied: false, total: rows.length, valid: good.length, invalid: bad.length, duplicates: good.filter((r) => r.duplicate).length, totals,
        rows: rows.map((r) => ({ row: r.row, errors: r.errors, duplicate: r.duplicate ?? null, duplicateOfRow: r.duplicateOfRow ?? null, suggestion: r.suggestion ?? null, localDate: r.doc?.localDate ?? null, amountMinor: r.doc?.amountMinor ?? null, currency: r.doc?.currency ?? null })),
        note: 'Nothing was saved. Send confirm: true (with a batchId) to save these rows.',
      };
    }

    if (typeof b.batchId !== 'string' || b.batchId.length < 8 || b.batchId.length > 60) throw badRequest('batchId (8-60 characters) is required so a retry cannot add the rows twice', 'idempotency_required');
    if (bad.length) throw badRequest(`${bad.length} row${bad.length === 1 ? ' has a problem' : 's have problems'} (first: row ${bad[0].row}: ${bad[0].errors[0]}). Nothing was saved.`, 'invalid_rows');

    const result = await storage.transaction(async () => {
      let created = 0, replayed = 0;
      for (const r of good) {
        const key = `bulk:${createHash('sha1').update(`${b.batchId}:${r.row}`).digest('hex')}`;
        const x = await txn.insertTx(user, r.raw, { key, source, ctx });
        x.replayed ? replayed++ : created++;
      }
      return { created, replayed };
    });
    const warnings = [], seenAcct = new Set();
    for (const r of good) if (!seenAcct.has(r.doc.accountId)) { seenAcct.add(r.doc.accountId); warnings.push(...(await txn.warningsFor(user.id, { accountId: r.doc.accountId }))); }
    await s.audit.record({ actorId: user.id, action: 'finance.bulk_add', meta: { created: result.created } });
    return { applied: true, ...result, warnings };
  }), { bodyLimit: 1024 * 1024 });

  // Stretches of 4+ days with nothing recorded, so the app can say "you have not logged anything since the 5th".
  // Days before your very first entry are never counted. `ongoing` means the stretch runs up to today.
  router.add('GET', `${P}/smart/gaps`, use(async ({ user, query }) => {
    const [st, txns] = await Promise.all([col.settings.get(user.id), all(col.txns, user.id)]), today = todayIn(st.timezone);
    const span = Math.min(366, Math.max(14, Number(query.get('days')) || 90)), min = Math.min(30, Math.max(2, Number(query.get('min')) || 4));
    const dates = new Set(txns.filter((t) => t.status !== 'voided').map((t) => t.localDate).filter((d) => d <= today));
    if (!dates.size) return { today, lastEntry: null, stretches: [] };
    const first = [...dates].sort()[0], from = addDays(today, -(span - 1)), start = first > from ? first : from, stretches = [];
    let run = null;
    for (let d = start; d <= today; d = addDays(d, 1)) {
      if (dates.has(d)) { if (run && run.days >= min) stretches.push(run); run = null; }
      else if (run) { run.to = d; run.days++; } else run = { from: d, to: d, days: 1 };
    }
    if (run && run.days >= min) stretches.push({ ...run, ongoing: true });
    return { today, lastEntry: [...dates].sort().at(-1), stretches: stretches.sort((a, b) => (a.to < b.to ? 1 : -1)).slice(0, 5) };
  }));
}
