// Orbit Android app only: switch on and manage "Bank and wallet alerts". The alerts themselves are kept by the Android shell
// (BankListener.java) and read by lib/notice.js; this is just the on / off screen and the list of what is waiting.
import { h, toast } from '../lib/api.js';
import { dialog, closer } from '/shared/ui.js';
import { captureStatus, captureWatch, captureOpen, captureClear, pending, overlayStatus, overlayConfigure, overlayOpenSettings, OVERLAY_LIMITS } from '../lib/capture.js';
import { WATCHED } from '../lib/notice.js';
import { S } from '../lib/forms.js';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// The alert popup (Android app only): a small window over other apps when a bank alert arrives, so you can say what it was in one tap.
// It never shows or stores a balance, and nothing is saved to Orbit from it: your choices wait here until you open Orbit and enter the PIN.
// Returns null outside the Android app (a browser has no popup, so there is nothing to set).
export function overlayPanel({ onChange = () => {} } = {}) {
  if (!overlayStatus().supported) return null;
  const box = h('section', { class: 'panel overlay-panel' }); let draft = null;
  const draw = () => {
    const st = overlayStatus(); draft = draft || { ...st };
    const err = h('p', { class: 'err', role: 'alert' });
    const on = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Show the alert popup', checked: draft.enabled ? '' : null });
    const delay = h('input', { type: 'number', inputmode: 'numeric', min: draft.unit === 'm' ? '1' : '0', max: String(draft.unit === 'm' ? OVERLAY_LIMITS.minutesMax : OVERLAY_LIMITS.secondsMax), value: String(draft.delay), 'aria-label': 'Delay before the popup' });
    const unit = h('div', { class: 'seg2', role: 'radiogroup', 'aria-label': 'Delay unit' }, [['s', 'Seconds'], ['m', 'Minutes']].map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(draft.unit === v), class: draft.unit === v ? 'on' : '', onclick: () => { draft.delay = Number(delay.value) || 0; draft.unit = v; if (v === 'm' && draft.delay < 1) draft.delay = 1; draw(); } }, l)));
    const snooze = h('input', { type: 'number', inputmode: 'numeric', min: String(OVERLAY_LIMITS.snoozeMin), max: String(OVERLAY_LIMITS.snoozeMax), value: String(draft.snoozeMinutes), 'aria-label': 'Remind me later, in minutes' });
    const presets = h('div', { class: 'chips presets' }, OVERLAY_LIMITS.snoozePresets.map((m) => h('button', { type: 'button', class: `chip-btn ${Number(snooze.value) === m ? 'on' : ''}`, onclick: () => { draft.snoozeMinutes = m; snooze.value = String(m); draw(); } }, m >= 60 ? `${m / 60} hr` : `${m} min`)));
    on.addEventListener('change', () => { draft.enabled = on.checked; });
    snooze.addEventListener('input', () => { draft.snoozeMinutes = snooze.value; });
    delay.addEventListener('input', () => { draft.delay = delay.value; });
    box.replaceChildren(h('h2', {}, 'Alert popup'),
      h('p', { class: 'sub' }, 'When OPay, PalmPay, Moniepoint or MoMo sends a money alert, a small popup appears over whatever you are doing. Tap what it was and Orbit keeps your answer until you open it. Nothing is saved without your Finance PIN, and the popup never shows a balance.'),
      h('label', { class: 'toggle-row' }, on, h('span', {}, 'Show the popup for new alerts')),
      h('div', { class: 'perm-row' }, h('span', { class: `badge ${st.permission ? '' : 'warn'}` }, st.permission ? 'Display over other apps: allowed' : 'Display over other apps: not allowed'),
        st.permission ? null : h('button', { class: 'btn small', type: 'button', onclick: () => overlayOpenSettings() }, 'Open Android settings')),
      st.permission ? null : h('p', { class: 'fine' }, 'Android needs your permission to draw over other apps. Until you allow it, alerts just wait here as before.'),
      field2('Show the popup after', h('div', { class: 'delay-row' }, delay, unit), 'Wait this long after an alert arrives. 0 seconds shows it straight away.'),
      field2('Remind me later (default)', h('div', {}, presets, snooze), 'How long "Remind me later" waits before the popup comes back. You can pick another time on the popup itself.'),
      err, h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => {
        const r = overlayConfigure({ enabled: draft.enabled, delay: draft.delay, unit: draft.unit, snoozeMinutes: draft.snoozeMinutes });
        if (!r.ok) { err.textContent = r.errors.join(' '); return; }
        draft = null; toast('Saved'); draw(); onChange();
      } }, 'Save popup settings')),
      S.setAsides?.length ? h('p', { class: 'fine' }, `${plural(S.setAsides.length, 'Set Aside')} can be picked on the popup (names only, never amounts).`) : null);
  };
  const vis = () => { if (!box.isConnected) { globalThis.document?.removeEventListener?.('visibilitychange', vis); return; } if (!globalThis.document?.hidden) { const keep = draft; draw(); draft = keep; } }; // back from Android settings: refresh the permission badge
  globalThis.document?.addEventListener?.('visibilitychange', vis); draw(); return box;
}
const field2 = (label, input, hint) => h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);

export function captureSheet({ onChange = () => {} } = {}) {
  const body = h('div', {}), d = dialog('Bank and wallet alerts', body); let sure = false;
  const draw = () => {
    const st = captureStatus(), p = pending(), on = st.enabled;
    const cbs = [], boxes = WATCHED.map((a) => {
      const cb = h('input', { type: 'checkbox', 'aria-label': a.label }); cb.checked = st.watch.includes(a.key); cbs.push(cb);
      cb.addEventListener('change', () => captureWatch(WATCHED.filter((x, i) => cbs[i].checked).map((x) => x.key)));
      return h('label', { class: 'check' }, cb, ` ${a.label}`);
    });
    body.replaceChildren(
      h('p', { class: 'sub' }, 'Orbit can notice transaction alerts from your wallet and bank apps and keep them here until you review and save them. They are read on this phone only. Nothing is saved to Orbit until you say so.'),
      h('p', { class: on ? 'bulk-sum' : 'bulk-warn', role: 'status' }, on ? 'Notification access is ON for Orbit.' : 'Notification access is OFF for Orbit.'),
      on ? null : h('div', {}, h('ol', { class: 'steps' },
        h('li', {}, 'Tap "Open notification access" and switch Orbit on.'),
        h('li', {}, 'If the switch is greyed out, Android is blocking apps installed outside the Play Store. Tap "Open Orbit app info", then the three dots at the top right, then "Allow restricted settings". Go back to step 1.'),
        h('li', {}, 'Come back to this screen.')),
        h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => captureOpen('access') }, 'Open notification access'), h('button', { class: 'btn small ghost', type: 'button', onclick: () => captureOpen('app') }, 'Open Orbit app info'))),
      h('p', { class: 'bulk-sum' }, 'Apps to watch'), h('div', { class: 'checks' }, boxes),
      h('p', { class: 'fine' }, 'Only alerts that mention an amount are kept, for 45 days, on this phone. Rewards, adverts and failed payments are never saved as money.'),
      p.count ? h('div', { class: 'row' }, h('p', {}, `${plural(p.count, 'alert')} waiting for review.`), h('button', { class: 'btn small', type: 'button', onclick: async () => { d.close(); (await import('./bulk.js')).bulkSheet({ notices: true, onDone: onChange }); } }, 'Review now'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { if (!sure) { sure = true; draw(); return; } captureClear(); sure = false; draw(); onChange(); } }, sure ? `Tap again to delete ${plural(st.count, 'alert')}` : 'Clear all')) : h('p', {}, 'Nothing waiting.'),
      h('p', { class: 'fine' }, 'Some phones (Tecno, Infinix, Xiaomi) stop background apps, so alerts can be missed. Set Orbit to "Unrestricted" in its battery settings.'),
      h('div', { class: 'row' }, h('button', { class: 'btn small ghost', type: 'button', onclick: () => captureOpen('battery') }, 'Open battery settings')),
      overlayPanel({ onChange }),
      h('div', { class: 'actions row' }, closer('Close')));
  };
  const vis = () => { if (!globalThis.document?.hidden) draw(); }; // coming back from Android settings refreshes the status
  globalThis.document?.addEventListener?.('visibilitychange', vis); d.addEventListener('close', () => globalThis.document?.removeEventListener?.('visibilitychange', vis));
  draw(); return d;
}
