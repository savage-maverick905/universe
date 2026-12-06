// Orbit's Android app can keep your bank and wallet alerts on the phone until you review them. This is the web side of that bridge
// (window.UniverseNative.capture*, see android/.../Bridge.java). In a browser or an installed web app there is no bridge, so every
// function here quietly does nothing and Orbit shows no notification features.
import { draftsFrom } from './notice.js';

const native = () => globalThis.UniverseNative || null;
const call = (name, ...a) => { try { const n = native(); return typeof n?.[name] === 'function' ? n[name](...a) : undefined; } catch { return undefined; } };
const json = (s, fallback) => { try { return JSON.parse(s ?? ''); } catch { return fallback; } };

export function captureStatus() {
  const s = json(call('captureStatus'), {}) || {};
  return { supported: s.supported === true, enabled: s.enabled === true, count: Number(s.count) || 0, watch: Array.isArray(s.watch) ? s.watch : [] };
}
export const captureSupported = () => captureStatus().supported;
export const captureItems = () => { const a = json(call('captureList'), []); return Array.isArray(a) ? a : []; };
export const captureDrop = (ids) => { const list = [...new Set(ids || [])].filter(Boolean); if (list.length) call('captureDrop', JSON.stringify(list)); };
export const captureWatch = (keys) => call('captureWatch', JSON.stringify(keys));
export const captureOpen = (what) => call('captureOpen', what);
export const captureClear = () => call('captureClear');

// What is waiting for review, worked out now from the raw alerts: { rows, checks, ignored, count }
export function pending() {
  const d = draftsFrom(captureItems());
  return { ...d, count: d.rows.length + d.checks.length };
}
