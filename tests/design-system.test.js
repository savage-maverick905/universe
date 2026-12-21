// The shared "Obsidian" design system and every app stylesheet built on it: readable colours, no undefined tokens, nothing loaded from the
// network (the apps must work offline), and the accessibility rules the redesign promises. Pure file checks: no server needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const APPS = ['finance', 'nova', 'pulsar', 'jupiter', 'inventory'];
const CSS = ['shared/theme.css', 'dashboard/styles.css', ...APPS.map((a) => `apps/${a}/styles.css`), 'apps/pulsar/boards.css', 'apps/pulsar/library.css'];
const HTML = ['dashboard/index.html', ...APPS.map((a) => `apps/${a}/index.html`)];
const theme = read('shared/theme.css');

// ---- WCAG 2 contrast
const hex = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const rootBlock = theme.slice(theme.indexOf(':root {'), theme.indexOf('*, *::before'));
const tok = (name) => { const m = new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})\\b`).exec(rootBlock); assert.ok(m, `--${name} is a hex colour in :root`); return m[1]; };

test('text colours meet WCAG AA (4.5:1) on every surface they are used on', () => {
  const surfaces = ['bg', 'bg2', 'card', 'raise'];
  for (const text of ['text', 'dim', 'mute', 'orange-light', 'success-text', 'warning-text', 'bad-text', 'info-text', 'blue']) {
    for (const s of surfaces) assert.ok(ratio(tok(text), tok(s)) >= 4.5, `--${text} on --${s} is ${ratio(tok(text), tok(s)).toFixed(2)}:1`);
  }
  assert.ok(ratio(tok('orange'), tok('bg')) >= 3, 'the orange accent is clearly visible on the canvas (non-text, 3:1)');
  assert.ok(ratio('#120700', tok('orange')) >= 4.5, 'button text on the orange primary button');
  assert.ok(ratio('#120700', tok('orange-hover')) >= 4.5, 'and on its lighter gradient end');
  assert.ok(ratio('#FFFFFF', tok('bad-solid')) >= 4.5, 'white text on the danger button');
  assert.ok(ratio('#FFFFFF', '#D63B41') >= 4.5, 'and on its lighter gradient end');
  assert.ok(ratio(tok('line-strong'), tok('card')) >= 1.2, 'borders are visible but quiet');
});

test('the surfaces step up from the canvas in a clear hierarchy', () => {
  const order = ['bg', 'bg2', 'card', 'raise', 'hover'].map((n) => lum(tok(n)));
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `surface ${i} is lighter than surface ${i - 1}`);
  assert.ok(lum(tok('bg')) < 0.01, 'the canvas is deep obsidian');
  for (const n of ['orange', 'orange-hover', 'orange-press', 'orange-soft', 'orange-glow', 'success', 'warning', 'danger', 'info', 'hairline', 'inner-hl', 'touch', 'ease']) assert.ok(new RegExp(`--${n}:`).test(rootBlock), `--${n} is defined`);
  assert.match(rootBlock, /--blue:/, '--blue stays defined, so every older stylesheet keeps working');
  assert.match(rootBlock, /--touch:\s*44px/);
});

// ---- tokens
const defined = new Set(); for (const f of CSS) for (const m of read(f).matchAll(/(--[a-z0-9-]+)\s*:/gi)) defined.add(m[1]);
const FROM_SCRIPT = new Set(['--ind', '--w', '--fc']); // set inline by Pulsar's scripts (block indent, column width, frame colour)
test('every var(--token) used by any stylesheet is defined somewhere, or has a fallback', () => {
  for (const f of CSS) {
    const css = read(f);
    for (const m of css.matchAll(/var\((--[a-z0-9-]+)\s*(,)?/gi)) {
      if (m[2]) continue; // var(--x, fallback)
      assert.ok(defined.has(m[1]) || FROM_SCRIPT.has(m[1]), `${f} uses ${m[1]} but nothing defines it`);
    }
  }
});

test('app stylesheets use the shared surfaces instead of redefining them (Pulsar keeps its light theme)', () => {
  for (const f of ['dashboard/styles.css', 'apps/finance/styles.css', 'apps/nova/styles.css', 'apps/jupiter/styles.css', 'apps/inventory/styles.css']) {
    const css = read(f);
    for (const t of ['--bg', '--bg2', '--card', '--raise', '--hover', '--line', '--line-strong']) assert.ok(!new RegExp(`(^|[;{\\s])${t}\\s*:`).test(css), `${f} redefines ${t}`);
  }
  assert.match(read('apps/pulsar/styles.css'), /html\[data-theme=light\]\s*\{[^}]*--bg:/);
});

// ---- offline: nothing from the network
test('no stylesheet or page loads fonts, styles, scripts or images from the network', () => {
  for (const f of CSS) {
    const css = read(f);
    assert.ok(!/@import/.test(css), `${f} has an @import`);
    for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) assert.ok(!/^(https?:)?\/\//i.test(m[2]), `${f} loads ${m[2]}`);
    assert.ok(!/@font-face[^}]*url\(\s*['"]?https?:/i.test(css), `${f} loads a web font`);
  }
  for (const f of HTML) {
    const html = read(f);
    assert.ok(!/<(link|script|img)[^>]+(href|src)=["']?(https?:)?\/\//i.test(html), `${f} references an external resource`);
    assert.match(html, /\/shared\/theme\.css/, `${f} uses the shared theme`);
    assert.match(html, /name="theme-color" content="#0A0A0C"/i, `${f} paints the browser bar the canvas colour`);
  }
  for (const m of ['dashboard', ...APPS.map((a) => `apps/${a}`)]) { const f = `${m}/app.webmanifest`; if (existsSync(join(ROOT, f))) assert.match(read(f), /"background_color": "#0A0A0C"/, f); }
  assert.match(read('android/app/src/main/res/values/colors.xml'), /theme_color">#0A0A0C/);
  assert.match(rootBlock, /--font:[^;]*system-ui/); assert.ok(!/fonts\.(googleapis|gstatic)/.test(theme));
});

// ---- the promises of the redesign
test('the design system ships the accessibility and ergonomics rules it promises', () => {
  assert.match(theme, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--orange\)/, 'a crisp focus ring');
  assert.match(theme, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation-duration:\s*\.001ms/, 'reduced motion switches animation off');
  assert.match(theme, /@media \(prefers-reduced-motion: reduce\)[^}]*transition-duration/, 'and transitions');
  assert.match(theme, /\.btn\s*\{[^}]*min-height:\s*var\(--touch\)/, 'buttons are at least 44px');
  assert.match(theme, /input\[type=text\][^{]*\{[^}]*min-height:\s*var\(--touch\)/, 'inputs too');
  assert.match(theme, /font-variant-numeric:\s*tabular-nums/); assert.match(theme, /\.big[^{]*\{[^}]*font-variant-numeric/s);
  assert.match(theme, /env\(safe-area-inset-bottom/); assert.match(theme, /env\(safe-area-inset-top/); assert.match(theme, /env\(safe-area-inset-left/);
  assert.match(theme, /\.side nav\s*\{[^}]*backdrop-filter:[^}]*blur/, 'a glass bottom bar');
  assert.match(theme, /dialog \.sheet::before\s*\{[^}]*border-radius:\s*999px/, 'sheets have a drag handle');
  assert.match(theme, /@keyframes sheet-in/); assert.match(theme, /dialog\.closing\s*\{[^}]*sheet-out/, 'and close smoothly');
  assert.match(theme, /input\[type=checkbox\]\[role=switch\]/, 'real switches');
  for (const c of ['.btn.ghost', '.btn.quiet', '.btn.danger', '.prog', '.meter', '.headroom', '.toast', '.empty', '.badge.warn', '.badge.bad']) assert.ok(theme.includes(c), `${c} is styled`);
  assert.match(theme, /\.prog\.exceeded > i|\.prog\.over > i/, 'progress bars show the over-limit state');
});

test('Orbit styles the new Set Aside, loan limit, popup and sync components', () => {
  const css = read('apps/finance/styles.css');
  for (const c of ['.sa-card', '.sa-row', '.sa-summary', '.sa-line', '.set-aside-chip', '.loan-card', '.loan-check.block', '.loan-check.warn', '.src-badge', '.hero-split', '.perm-row', '.delay-row', '.sync-status', '.pulsar-panel', '.overlay-panel']) assert.ok(css.includes(c), `Orbit styles ${c}`);
  // every class the Orbit views add for these features has a rule somewhere (Orbit, shared theme)
  const all = css + theme;
  for (const f of ['setasides.js', 'pulsarsync.js']) for (const m of read(`apps/finance/views/${f}`).matchAll(/class: '([a-z0-9 -]+)'/g)) for (const cls of m[1].split(' ')) if (/^(sa|set-aside|sync|pulsar|loan|perm|delay|overlay)/.test(cls)) assert.ok(all.includes(`.${cls}`), `${f} uses .${cls} with no style`);
});

test('the shared Pulsar link strip and each app stylesheet are on the new system', () => {
  assert.match(read('apps/pulsar/library.css'), /\.pl-strip\s*\{[^}]*box-shadow:\s*var\(--shadow-1\)/);
  assert.match(read('apps/jupiter/styles.css'), /\.mini\s*\{[^}]*backdrop-filter/);
  assert.match(read('apps/nova/styles.css'), /\.task input\[type=checkbox\][^{]*\{[^}]*accent-color:\s*var\(--orange\)/);
  assert.match(read('dashboard/styles.css'), /\.app\s*\{[^}]*var\(--shadow-1\)/);
  assert.match(read('apps/inventory/styles.css'), /\.item\s*\{[^}]*min-height/);
  for (const f of [...APPS.map((a) => `apps/${a}/styles.css`), 'dashboard/styles.css']) assert.match(read(f), /Obsidian design system/, `${f} carries the Obsidian block`);
  assert.ok(readdirSync(join(ROOT, 'shared')).includes('theme.css'));
});
