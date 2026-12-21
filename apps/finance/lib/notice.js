// Turns captured bank / wallet notifications (OPay, PalmPay, Moniepoint, MoMo) into transaction drafts. Text work only.
// The Android shell just hands over the raw title and text; reading them happens here, so it is testable and fixable without
// rebuilding the APK. Anything it is not sure about becomes "check this one" instead of a guess: it never saves money by itself.

export const WATCHED = [
  { key: 'opay', label: 'OPay', match: /opay/i },
  { key: 'palmpay', label: 'PalmPay', match: /palm\s?pay/i },
  { key: 'moniepoint', label: 'Moniepoint', match: /monie\s?point/i },
  { key: 'momo', label: 'MoMo', match: /\bmomo\b|mtn\s?momo/i },
];
export const appOf = (label) => WATCHED.find((a) => a.match.test(String(label || ''))) || null;

const clean = (s) => String(s ?? '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const CUR = String.raw`(?:₦|NGN\.?|N(?=\d))\s?`, NUM = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`, AMT = `${CUR}${NUM}`;
const re = (src, flags = 'i') => new RegExp(src, flags);
const cents = (s) => { const [w, f = ''] = String(s).replace(/,/g, '').split('.'); return `${w.replace(/^0+(?=\d)/, '')}.${(f + '00').slice(0, 2)}`; };
const tidy = (s) => clean(s).replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '');
const PROMO = /\b(congratulations|congrats|reward(?:ed|s)?|cash\s?back|bonus|promo(?:tion)?|win|offer|discount|giveaway|refer(?:ral)?|earn|spin|lucky|comeback|survey)\b/i;
const FAILED = /\b(failed|unsuccessful|declined|not successful|could not be completed|insufficient)\b/i, REVERSED = /\b(revers(?:al|ed)|refund(?:ed)?)\b/i;

// "TRANSFER TO POS Transfer-NAME Bank *****86341/TRF|2MPT9b1qw|2129165390181867520. View in your app" -> the readable part, plus a reference
function narration(raw) {
  let s = tidy(String(raw).replace(/\s*View (?:in|on|your)\b.*$/i, '')), ref = null;
  const parts = s.split('|').map((x) => x.trim());
  if (parts.length > 1) { s = parts[0]; ref = parts.slice(1).find((x) => x.length >= 6) || null; }
  s = s.replace(/\s*\*{3,}\d*\/?[A-Za-z]*$/, '').replace(/\*{3,}\d*/g, '').replace(/\s+/g, ' ');
  return { text: tidy(s).slice(0, 120), ref };
}

// parseNotice({ title, text, app }) ->
//   { kind: 'txn', type: 'income'|'expense', amount, description, counterparty, ref, accountHint } | { kind: 'check', reason, amount?, type? } | { kind: 'ignore', reason }
export function parseNotice({ title = '', text = '' } = {}) {
  const t = clean(title), b = clean(text), all = `${t} ${b}`.trim();
  const found = re(AMT).exec(all), amount = found ? cents(found[1]) : null, hint = /\baccount\s+([\dxX*]{3,})/i.exec(b)?.[1] || null;
  const txn = (type, description, extra = {}) => ({ kind: 'txn', type, amount: cents(extra.amount ?? amount), description: tidy(description).slice(0, 120), counterparty: extra.counterparty || '', ref: extra.ref || null, accountHint: hint });
  const check = (reason, type) => ({ kind: 'check', reason, ...(amount ? { amount } : {}), ...(type ? { type } : {}) });
  if (!all || !found) return { kind: 'ignore', reason: 'No amount' };
  if (REVERSED.test(all)) return check('A reversal or refund. If money came back to you, add it as money in.');
  if (FAILED.test(all)) return { kind: 'ignore', reason: 'Failed, so no money moved' };
  let m;
  if ((m = re(`^(.{2,80}?)\\s+has sent you\\s+${AMT}`).exec(b))) return txn('income', `From ${tidy(m[1])}`, { amount: m[2], counterparty: tidy(m[1]) });
  if ((m = re(`transfer of\\s+${AMT}\\s+to\\s+(.+?)(?:\\s*\\(([^)]{1,30})\\))?\\s+has been`).exec(b))) return txn('expense', `To ${tidy(m[2])}${m[3] ? ` (${tidy(m[3])})` : ''}`, { amount: m[1], counterparty: tidy(m[2]) });
  if ((m = re(`\\b(debited|credited)\\b\\s*(?:with|by)?\\s*${AMT}(?:\\s+(?:for|on|being)\\s+(.*))?$`).exec(b))) {
    const n = narration(m[3] || ''), type = m[1].toLowerCase() === 'debited' ? 'expense' : 'income';
    return txn(type, n.text || (type === 'expense' ? 'Debit' : 'Credit'), { amount: m[2], ref: n.ref });
  }
  if ((m = re(`\\byou(?:'ve|’ve| have)?\\s+received\\s+${AMT}\\s+from\\s+(.+?)(?:[.,]|\\s+(?:on|at|ref|via)\\b|$)`).exec(b))) return txn('income', `From ${tidy(m[2])}`, { amount: m[1], counterparty: tidy(m[2]) });
  if ((m = re(`\\byou(?:'ve|’ve| have)?\\s+(?:sent|paid|transferred)\\s+${AMT}\\s+to\\s+(.+?)(?:[.,]|\\s+(?:on|at|ref|via)\\b|$)`).exec(b))) return txn('expense', `To ${tidy(m[2])}`, { amount: m[1], counterparty: tidy(m[2]) });
  if (PROMO.test(t)) return check('Looks like a reward or a promotion. Add it only if money really arrived.');
  if (/\b(airtime|data|electricity|power|cable|tv|bill|betting|recharge|purchase|payment)\b/i.test(all) && /\b(successful|completed|purchase of|paid)\b/i.test(all)) return txn('expense', b.split(/(?<=[.!])\s/)[0]);
  if (/\bdebit(?:ed)?\b/i.test(t)) return txn('expense', b.split(/(?<=[.!])\s/)[0] || t);
  if (/\bcredit(?:ed)?\b/i.test(t)) return txn('income', b.split(/(?<=[.!])\s/)[0] || t);
  if (/\b(transfer|received|sent|withdraw|deposit|payment|pos)\b/i.test(all)) return check('I could not tell whether this is money in or money out.');
  return { kind: 'ignore', reason: 'Not a transaction' };
}

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// Two alerts for the same move: money OUT of one of your apps and money IN to another, same amount, within minutes. That is one transfer.
export function pairTransfers(rows, { windowMs = 10 * 60 * 1000 } = {}) {
  const used = new Set(), out = [];
  for (const e of rows) {
    if (e.type !== 'expense' || used.has(e)) continue;
    const mate = rows.filter((i) => i.type === 'income' && !used.has(i) && i.app && e.app && i.app !== e.app && i.amount === e.amount && Math.abs(i.ts - e.ts) <= windowMs).sort((a, b) => Math.abs(a.ts - e.ts) - Math.abs(b.ts - e.ts))[0];
    if (!mate) continue;
    used.add(e); used.add(mate);
    out.push({ type: 'transfer', amount: e.amount, ts: Math.min(e.ts, mate.ts), date: localDate(Math.min(e.ts, mate.ts)), fromApp: e.app, toApp: mate.app, description: `${e.appLabel} to ${mate.appLabel}`, notes: `Both alerts: ${e.appLabel} out, ${mate.appLabel} in`, ids: [...e.ids, ...mate.ids], counterparty: '', app: e.app, appLabel: e.appLabel });
  }
  return [...rows.filter((r) => !used.has(r)), ...out].sort((a, b) => a.ts - b.ts);
}

// draftsFrom(items) -> { rows: draft rows (money in/out and transfers), checks: [unclear ones], ignored: [ids to forget] }
// items: [{ id, app (the app's name on the phone), title, text, ts }]
export function draftsFrom(items) {
  const rows = [], checks = [], ignored = [], seen = new Map();
  for (const it of [...(items || [])].sort((a, b) => a.ts - b.ts)) {
    const app = appOf(it.app); if (!app) { ignored.push(it.id); continue; }
    const key = `${app.key}|${clean(it.title)}|${clean(it.text)}`, prev = seen.get(key);
    if (prev && Math.abs(it.ts - prev.ts) < 2 * 60 * 1000) { prev.ids.push(it.id); continue; } // the same alert posted twice
    const r = parseNotice(it);
    if (r.kind === 'ignore') { ignored.push(it.id); continue; }
    if (r.kind === 'check') { const c = { ids: [it.id], app: app.key, appLabel: app.label, ts: it.ts, date: localDate(it.ts), title: clean(it.title), text: clean(it.text), reason: r.reason, amount: r.amount || '', type: r.type || '' }; checks.push(c); seen.set(key, c); continue; }
    const d = { ids: [it.id], app: app.key, appLabel: app.label, ts: it.ts, date: localDate(it.ts), type: r.type, amount: r.amount, description: r.description, counterparty: r.counterparty, notes: `${app.label} notification${r.ref ? `, ref ${r.ref}` : ''}`, accountHint: r.accountHint };
    rows.push(d); seen.set(key, d);
  }
  return { rows: pairTransfers(rows), checks, ignored };
}

// The account in Orbit that belongs to an app: the one whose name contains the app's name ("OPay", "My PalmPay").
export function accountForApp(appKey, accounts) {
  const a = WATCHED.find((x) => x.key === appKey); if (!a) return '';
  return (accounts || []).find((x) => !x.archived && a.match.test(x.name))?.id || '';
}

// ---------------------------------------------------------------------------------------------------------------------
// Choices made on the phone's alert popup (Android overlay). The popup only records WHAT YOU SAID about an alert (never a balance, never a
// save): { id, group, type, setAsideId?, ts }. Orbit applies them here, when you review, so the Finance PIN is never bypassed.
//   group "regular"   type income | expense | transfer
//   group "loan"      type borrowed | lent | repayment
//   group "set_aside" type expense, with the Set Aside's id
// ---------------------------------------------------------------------------------------------------------------------
export const CHOICE_TYPES = Object.freeze({ regular: ['income', 'expense', 'transfer'], loan: ['borrowed', 'lent', 'repayment'], set_aside: ['expense'] });
const ID = /^[A-Za-z0-9_-]{1,80}$/;
export function cleanChoices(raw) {
  const out = []; if (!Array.isArray(raw)) return out;
  for (const c of raw) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !ID.test(c.id) || !CHOICE_TYPES[c.group]?.includes(c.type)) continue;
    if (c.group === 'set_aside' && !(typeof c.setAsideId === 'string' && ID.test(c.setAsideId))) continue;
    out.push({ id: c.id, group: c.group, type: c.type, ...(c.group === 'set_aside' ? { setAsideId: c.setAsideId } : {}), ts: Number.isFinite(c.ts) ? c.ts : 0 });
  }
  return out;
}

// d: draftsFrom() result. setAsides: [{ id, parentAccountId }] of the ones that still exist and are active (a choice for a Set Aside that is gone is ignored).
// Returns { rows, checks, loans, ignored }. Loan choices move an alert out of rows/checks into loans: they are recorded as debts, not transactions.
export function applyChoices(d, choices, setAsides = []) {
  const latest = new Map();
  for (const c of cleanChoices(choices)) { const p = latest.get(c.id); if (!p || c.ts >= p.ts) latest.set(c.id, c); }
  const live = new Map((setAsides || []).map((x) => [x.id, x]));
  const pick = (ids) => (ids || []).map((i) => latest.get(i)).filter(Boolean).sort((a, b) => b.ts - a.ts)[0] || null;
  const rows = [], checks = [], loans = [];
  const toLoan = (x, c, direction) => loans.push({ ids: x.ids, app: x.app, appLabel: x.appLabel, date: x.date, ts: x.ts, amount: x.amount, description: x.description || x.title || '', counterparty: x.counterparty || '', kind: c.type, direction, notes: `${x.appLabel} notification` });
  for (const r of d.rows) {
    const c = pick(r.ids);
    if (!c) { rows.push(r); continue; }
    if (c.group === 'loan') { toLoan(r, c, r.type === 'income' ? 'in' : 'out'); continue; }
    if (r.type === 'transfer') { rows.push(r); continue; } // two alerts already made one move between your accounts: leave it
    if (c.group === 'set_aside') { const sa = live.get(c.setAsideId); rows.push(sa ? { ...r, type: 'expense', setAsideId: sa.id, setAsideAccountId: sa.parentAccountId } : r); continue; }
    if (c.type === 'transfer') { rows.push({ ...r, type: 'transfer', fromApp: r.type === 'expense' ? r.app : '', toApp: r.type === 'income' ? r.app : '', description: r.description || `${r.appLabel} move` }); continue; }
    rows.push({ ...r, type: c.type });
  }
  for (const x of d.checks) {
    const c = pick(x.ids);
    if (!c || !x.amount) { checks.push(x); continue; } // no amount was read: it cannot become a row, so it stays for you to look at
    if (c.group === 'loan') { toLoan(x, c, x.type === 'income' ? 'in' : 'out'); continue; }
    const base = { ids: x.ids, app: x.app, appLabel: x.appLabel, ts: x.ts, date: x.date, amount: x.amount, description: `${x.appLabel}: ${x.title || 'alert'}`.slice(0, 120), counterparty: '', notes: `${x.appLabel} notification`, accountHint: null };
    if (c.group === 'set_aside') { const sa = live.get(c.setAsideId); if (!sa) { checks.push(x); continue; } rows.push({ ...base, type: 'expense', setAsideId: sa.id, setAsideAccountId: sa.parentAccountId }); continue; }
    rows.push(c.type === 'transfer' ? { ...base, type: 'transfer', fromApp: '', toApp: '' } : { ...base, type: c.type });
  }
  return { rows: rows.sort((a, b) => a.ts - b.ts), checks, loans, ignored: d.ignored };
}

// The limits the popup settings obey, in one place (Bridge.java / Overlay.java clamp to the same numbers).
export const OVERLAY_LIMITS = Object.freeze({ secondsMax: 600, minutesMax: 180, snoozeMin: 1, snoozeMax: 720, snoozePresets: [5, 15, 30, 60] });
export function cleanOverlayConfig(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}, errors = [], L = OVERLAY_LIMITS;
  const unit = o.unit === 'm' || o.unit === 'minutes' ? 'm' : o.unit === 's' || o.unit === 'seconds' || o.unit == null ? 's' : null;
  if (!unit) errors.push('Choose seconds or minutes for the delay.');
  const delay = typeof o.delay === 'string' && /^\d{1,4}$/.test(o.delay.trim()) ? Number(o.delay) : o.delay;
  if (!Number.isInteger(delay)) errors.push('The delay must be a whole number.');
  else if (unit === 's' && (delay < 0 || delay > L.secondsMax)) errors.push(`The delay can be 0 to ${L.secondsMax} seconds. Use minutes for longer.`);
  else if (unit === 'm' && (delay < 1 || delay > L.minutesMax)) errors.push(`The delay can be 1 to ${L.minutesMax} minutes.`);
  const snooze = typeof o.snoozeMinutes === 'string' && /^\d{1,4}$/.test(o.snoozeMinutes.trim()) ? Number(o.snoozeMinutes) : o.snoozeMinutes;
  if (!Number.isInteger(snooze) || snooze < L.snoozeMin || snooze > L.snoozeMax) errors.push(`Remind me later can be ${L.snoozeMin} to ${L.snoozeMax} minutes.`);
  if (typeof o.enabled !== 'boolean') errors.push('Turn the popup on or off.');
  return errors.length ? { ok: false, errors } : { ok: true, value: { enabled: o.enabled, delay, unit, snoozeMinutes: snooze } };
}
