// Orbit Android app only: switch on and manage "Bank and wallet alerts". The alerts themselves are kept by the Android shell
// (BankListener.java) and read by lib/notice.js; this is just the on / off screen and the list of what is waiting.
import { h } from '../lib/api.js';
import { dialog, closer } from '/shared/ui.js';
import { captureStatus, captureWatch, captureOpen, captureClear, pending } from '../lib/capture.js';
import { WATCHED } from '../lib/notice.js';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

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
      h('div', { class: 'actions row' }, closer('Close')));
  };
  const vis = () => { if (!globalThis.document?.hidden) draw(); }; // coming back from Android settings refreshes the status
  globalThis.document?.addEventListener?.('visibilitychange', vis); d.addEventListener('close', () => globalThis.document?.removeEventListener?.('visibilitychange', vis));
  draw(); return d;
}
