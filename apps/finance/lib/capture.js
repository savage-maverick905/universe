// Orbit's Android app can keep your bank and wallet alerts on the phone until you review them. This is the web side of that bridge
// (window.UniverseNative.capture*, see android/.../Bridge.java). In a browser or an installed web app there is no bridge, so every
// function here quietly does nothing and Orbit shows no notification features.
import { draftsFrom, applyChoices, cleanChoices, cleanOverlayConfig, OVERLAY_LIMITS } from './notice.js';

const native = () => globalThis.UniverseNative || null;
const call = (name, ...a) => { try { const n = native(); return typeof n?.[name] === 'function' ? n[name](...a) : undefined; } catch { return undefined; } };
const json = (s, fallback) => { try { return JSON.parse(s ?? ''); } catch { return fallback; } };

export function captureStatus() {
  const s = json(call('captureStatus'), {}) || {};
  return { supported: s.supported === true, enabled: s.enabled === true, count: Number(s.count) || 0, watch: Array.isArray(s.watch) ? s.watch : [] };
}
export const captureSupported = () => captureStatus().supported;
export const captureItems = () => { const a = json(call('captureList'), []); return Array.isArray(a) ? a : []; };
export const captureDrop = (ids) => { const list = [...new Set(ids || [])].filter(Boolean); if (list.length) call('captureDrop', JSON.stringify(list)); }; // the phone also forgets any popup choice for them
export const captureWatch = (keys) => call('captureWatch', JSON.stringify(keys));
export const captureOpen = (what) => call('captureOpen', what);
export const captureClear = () => call('captureClear');

// ---------- the alert popup (Android overlay, Orbit app only). In a browser every one of these is a quiet no-op. ----------
export const overlayDefaults = Object.freeze({ supported: false, permission: false, enabled: false, delay: 10, unit: 's', snoozeMinutes: 15, pending: 0 });
export function overlayStatus() {
  const s = json(call('overlayStatus'), {}) || {};
  const unit = s.unit === 'm' ? 'm' : 's', num = (x, d) => (Number.isInteger(x) ? x : d);
  return { supported: s.supported === true, permission: s.permission === true, enabled: s.enabled === true, delay: num(s.delay, overlayDefaults.delay), unit, snoozeMinutes: num(s.snoozeMinutes, overlayDefaults.snoozeMinutes), pending: num(s.pending, 0) };
}
export const overlaySupported = () => overlayStatus().supported;
export const overlayOpenSettings = () => call('overlayOpenSettings');
// Validates first (same limits as the phone), then hands over. Returns { ok, errors? }.
export function overlayConfigure(cfg) {
  const r = cleanOverlayConfig(cfg); if (!r.ok) return r;
  call('overlayConfig', JSON.stringify(r.value)); return r;
}
// Names only. Anything that looks like an amount is dropped here as well as on the server, so a balance can never reach the popup by mistake.
let lastLabels = '';
export function syncSetAsideLabels(labels) {
  const clean = (Array.isArray(labels) ? labels : []).filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string').slice(0, 100)
    .map((x) => ({ id: x.id, name: x.name.slice(0, 60), parentAccountId: String(x.parentAccountId || ''), parentName: String(x.parentName || '').slice(0, 60) }));
  const out = JSON.stringify(clean); if (out === lastLabels) return false; lastLabels = out;
  call('overlaySetAsides', out); return true;
}
export const overlayChoices = () => cleanChoices(json(call('overlayPending'), []));
export const overlayClear = (ids) => { const list = [...new Set(ids || [])].filter(Boolean); if (list.length) call('overlayClear', JSON.stringify(list)); };
export { OVERLAY_LIMITS };

// What is waiting for review, worked out now from the raw alerts and anything you chose on the popup: { rows, checks, loans, ignored, count }
// setAsides: the active ones (so a choice for a Set Aside that no longer exists is ignored).
export function pending(setAsides = []) {
  const d = applyChoices(draftsFrom(captureItems()), overlayChoices(), setAsides);
  return { ...d, count: d.rows.length + d.checks.length + d.loans.length };
}
