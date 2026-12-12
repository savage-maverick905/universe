// Branded bank & wallet icon catalog for Orbit accounts.
// Renders crisp pure-SVG brand marks (so nothing leaks extra text into fake-DOM tests or screen readers).
import { h } from './api.js';
import { icon } from '/shared/icons.js';

export const BANKS = [
  { id: 'opay', name: 'OPay', short: 'O', bg: '#1DCF9F', bg2: '#0FA97F', fg: '#FFFFFF', ring: '#5AF0C8', aliases: ['opay', 'o-pay'], glyph: '<circle cx="16" cy="16" r="7.5" fill="none" stroke="currentColor" stroke-width="3.6"/><circle cx="22" cy="10" r="2.2" fill="#FFFFFF"/>' },
  { id: 'palmpay', name: 'PalmPay', short: 'P', bg: '#6E2AF5', bg2: '#4B14B8', fg: '#FFFFFF', ring: '#A78BFA', aliases: ['palmpay', 'palm pay'] },
  { id: 'moniepoint', name: 'Moniepoint', short: 'M', bg: '#0B5FFF', bg2: '#063EC2', fg: '#FFFFFF', ring: '#60A5FA', aliases: ['moniepoint', 'monie point'] },
  { id: 'kuda', name: 'Kuda', short: 'K', bg: '#40196D', bg2: '#2B0E4E', fg: '#FFFFFF', ring: '#A855F7', aliases: ['kuda', 'kuda bank'] },
  { id: 'gtbank', name: 'GTBank', short: 'GT', bg: '#DD4F05', bg2: '#B53B00', fg: '#FFFFFF', ring: '#FB923C', aliases: ['gtbank', 'gtb', 'gtco', 'guaranty trust'] },
  { id: 'access', name: 'Access Bank', short: 'AC', bg: '#F58220', bg2: '#003B71', fg: '#FFFFFF', ring: '#FDBA74', aliases: ['access', 'access bank', 'diamond'], glyph: '<path d="M9 21 16 10l7 11M12.5 21 16 15.5 19.5 21" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'zenith', name: 'Zenith Bank', short: 'Z', bg: '#E30613', bg2: '#A8040E', fg: '#FFFFFF', ring: '#FCA5A5', aliases: ['zenith', 'zenith bank'] },
  { id: 'uba', name: 'UBA', short: 'UBA', bg: '#D61F26', bg2: '#991217', fg: '#FFFFFF', ring: '#F87171', aliases: ['uba', 'united bank for africa'] },
  { id: 'firstbank', name: 'First Bank', short: 'FB', bg: '#003B65', bg2: '#00223D', fg: '#F4C430', ring: '#F4C430', aliases: ['first bank', 'firstbank', 'fbn'] },
  { id: 'fidelity', name: 'Fidelity', short: 'FD', bg: '#0B2A6B', bg2: '#071B47', fg: '#62BB46', ring: '#62BB46', aliases: ['fidelity', 'fidelity bank'] },
  { id: 'stanbic', name: 'Stanbic IBTC', short: 'SB', bg: '#0033A1', bg2: '#001F66', fg: '#FFFFFF', ring: '#60A5FA', aliases: ['stanbic', 'ibtc', 'stanbic ibtc'] },
  { id: 'wema', name: 'Wema / ALAT', short: 'AL', bg: '#990D81', bg2: '#6B085B', fg: '#FFFFFF', ring: '#E879F9', aliases: ['wema', 'alat', 'wema bank'] },
  { id: 'sterling', name: 'Sterling', short: 'ST', bg: '#D9272E', bg2: '#8F151A', fg: '#FFFFFF', ring: '#FCA5A5', aliases: ['sterling', 'sterling bank'] },
  { id: 'fcmb', name: 'FCMB', short: 'FC', bg: '#5C2D91', bg2: '#3B1961', fg: '#F5B93C', ring: '#F5B93C', aliases: ['fcmb', 'first city monument'] },
  { id: 'polaris', name: 'Polaris', short: 'PL', bg: '#6F2C91', bg2: '#481863', fg: '#FFFFFF', ring: '#C084FC', aliases: ['polaris', 'vulte', 'skye'] },
  { id: 'providus', name: 'Providus', short: 'PV', bg: '#1F2937', bg2: '#111827', fg: '#EAB308', ring: '#EAB308', aliases: ['providus', 'providus bank'] },
  { id: 'union', name: 'Union Bank', short: 'UB', bg: '#009ADE', bg2: '#006EA3', fg: '#FFFFFF', ring: '#7DD3FC', aliases: ['union', 'union bank'] },
  { id: 'ecobank', name: 'Ecobank', short: 'EC', bg: '#005B82', bg2: '#003D59', fg: '#A3E635', ring: '#A3E635', aliases: ['ecobank', 'eco bank'] },
  { id: 'piggyvest', name: 'PiggyVest', short: 'PV', bg: '#0D60D8', bg2: '#083E8F', fg: '#FFFFFF', ring: '#60A5FA', aliases: ['piggyvest', 'piggybank', 'piggy vest'] },
  { id: 'cowrywise', name: 'Cowrywise', short: 'CW', bg: '#0066F5', bg2: '#0044AA', fg: '#FFFFFF', ring: '#93C5FD', aliases: ['cowrywise', 'cowry'] },
  { id: 'carbon', name: 'Carbon', short: 'CB', bg: '#4B1C71', bg2: '#2C0E45', fg: '#FFFFFF', ring: '#C084FC', aliases: ['carbon', 'paylater'] },
  { id: 'fairmoney', name: 'FairMoney', short: 'FM', bg: '#16A34A', bg2: '#0E7032', fg: '#FFFFFF', ring: '#86EFAC', aliases: ['fairmoney', 'fair money'] },
  { id: 'chipper', name: 'Chipper', short: 'CC', bg: '#2A1F5D', bg2: '#19123B', fg: '#38BDF8', ring: '#38BDF8', aliases: ['chipper', 'chipper cash'] },
  { id: 'momo', name: 'MoMo', short: 'MM', bg: '#FFCC00', bg2: '#D9A700', fg: '#111827', ring: '#FEF08A', aliases: ['momo', 'mtn momo', 'momo psb'] },
  { id: 'paystack', name: 'Paystack', short: 'PS', bg: '#00C3F7', bg2: '#0092BA', fg: '#011B33', ring: '#7DD3FC', aliases: ['paystack'] },
  { id: 'flutterwave', name: 'Flutterwave', short: 'FW', bg: '#F5A623', bg2: '#C97F0A', fg: '#111827', ring: '#FDE68A', aliases: ['flutterwave', 'barter'] },
  { id: 'wise', name: 'Wise', short: 'W', bg: '#9FE870', bg2: '#75C947', fg: '#163300', ring: '#BEF264', aliases: ['wise', 'transferwise'] },
  { id: 'grey', name: 'Grey', short: 'GR', bg: '#334155', bg2: '#1E293B', fg: '#FFFFFF', ring: '#94A3B8', aliases: ['grey', 'grey.co', 'geegpay', 'payoneer'] },
];

export const KIND_ICONS = {
  cash: { id: 'cash', name: 'Cash', icon: 'wallet', bg: '#15803D', bg2: '#14532D', fg: '#DCFCE7' },
  bank: { id: 'bank', name: 'Bank', icon: 'bank', bg: '#2563EB', bg2: '#1D4ED8', fg: '#DBEAFE' },
  mobile_money: { id: 'mobile_money', name: 'Mobile money', icon: 'phone', bg: '#0D9488', bg2: '#0F766E', fg: '#CCFBF1' },
  savings: { id: 'savings', name: 'Savings', icon: 'target', bg: '#0284C7', bg2: '#0369A1', fg: '#E0F2FE' },
  wallet: { id: 'wallet', name: 'Wallet', icon: 'wallet', bg: '#EA580C', bg2: '#C2410C', fg: '#FFEDD5' },
  credit: { id: 'credit', name: 'Credit', icon: 'star', bg: '#DB2777', bg2: '#9D174D', fg: '#FCE7F3' },
  investment: { id: 'investment', name: 'Investment', icon: 'trend', bg: '#7C3AED', bg2: '#5B21B6', fg: '#EDE9FE' },
  other: { id: 'other', name: 'Other', icon: 'layers', bg: '#475569', bg2: '#334155', fg: '#F1F5F9' },
};

const BY_ID = new Map([...BANKS, ...Object.values(KIND_ICONS)].map((b) => [b.id, b]));

export function detectBank(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s.trim()) return null;
  for (const b of BANKS) {
    if (b.aliases.some((a) => s.includes(a))) return b;
  }
  return null;
}

export function resolveBank(account) {
  if (!account) return KIND_ICONS.wallet;
  if (account.icon && BY_ID.has(account.icon)) return BY_ID.get(account.icon);
  const hit = detectBank(`${account.provider || ''} ${account.name || ''}`);
  if (hit) return hit;
  return KIND_ICONS[account.kind] || KIND_ICONS.wallet;
}

export function bankOptionMeta(account) {
  const b = resolveBank(account);
  if (b.short) return { badge: b.short, bg: b.bg, fg: b.fg };
  return { icon: b.icon || 'wallet', bg: b.bg, fg: b.fg };
}

function brandSvg(b, px) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 32 32');
  s.setAttribute('width', px);
  s.setAttribute('height', px);
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'bank-svg');
  if (b.glyph) {
    s.innerHTML = `<g color="${b.fg}">${b.glyph}</g>`;
  } else {
    const fs = b.short.length >= 3 ? 9.5 : b.short.length === 2 ? 11.5 : 14;
    s.innerHTML = `<text x="16" y="16.8" text-anchor="middle" dominant-baseline="central" fill="${b.fg}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-weight="800" font-size="${fs}" letter-spacing="-0.03em">${b.short}</text>`;
  }
  return s;
}

export function bankBadge(account, size = 'md') {
  const b = account && account.bg ? account : resolveBank(account);
  const px = size === 'sm' ? 22 : size === 'lg' ? 42 : 36;
  const el = h('span', {
    class: `bank-ico ${size}`,
    'aria-hidden': 'true',
    style: `background:linear-gradient(145deg,${b.bg},${b.bg2 || b.bg});color:${b.fg};${b.ring ? `--bank-ring:${b.ring}` : ''}`,
    title: b.name,
  });
  if (b.short) el.append(brandSvg(b, px));
  else el.append(icon(b.icon || 'wallet', Math.round(px * 0.52)));
  return el;
}

export function bankPicker(initialValue = '', onChange = () => {}) {
  let val = initialValue || '';
  const items = [{ id: '', name: 'Auto' }, ...BANKS, ...Object.values(KIND_ICONS)];
  const btns = [];
  const wrap = h('div', { class: 'bank-pick', role: 'radiogroup', 'aria-label': 'Bank or account icon' });
  const paint = () => btns.forEach(({ id, btn }) => {
    const on = id === val;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  for (const item of items) {
    const btn = h('button', {
      type: 'button',
      class: `bank-pick-btn${item.id === val ? ' on' : ''}`,
      role: 'radio',
      'aria-checked': item.id === val ? 'true' : 'false',
      title: item.name,
      onclick: () => { val = item.id; paint(); onChange(val); },
    }, item.id ? bankBadge(item, 'sm') : h('span', { class: 'bank-auto' }, icon('sparkle', 14)), h('span', { class: 'bank-pick-lbl' }, item.name));
    btns.push({ id: item.id, btn });
    wrap.append(btn);
  }
  Object.defineProperty(wrap, 'value', { get: () => val, set: (v) => { val = v || ''; paint(); } });
  return wrap;
}
