// Verify the light theme is actually readable — not just that it applied.
//
// The failure mode for a theme switch is never "nothing happened"; it is one
// element that kept its old colour and is now grey-on-grey. That is invisible
// to a smoke test and obvious to a user, so this measures real contrast on
// real rendered elements in both themes.

import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9555);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (!page) { console.error('no renderer page'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
let id = 0;
const pend = new Map();
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
});
const send = (method, params = {}) => {
  const n = ++id;
  const p = new Promise((r) => pend.set(n, r));
  ws.send(JSON.stringify({ id: n, method, params }));
  return p;
};
const ev = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + String(e).slice(0, 70));
  return r.result?.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fail += 1;
};

// Relative luminance + WCAG contrast, computed in the page against the
// genuinely computed styles (so inherited and semi-transparent colours count).
const CONTRAST_FN = `
  window.__lum = (c) => {
    const m = c.match(/[\\d.]+/g).map(Number);
    const [r,g,b] = m.slice(0,3).map(v => {
      v /= 255;
      return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4);
    });
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  window.__flatten = (el) => {
    // Walk up until an opaque background is found, so text on a transparent
    // element is measured against what is really behind it.
    let n = el;
    while (n && n !== document.documentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      const a = bg.match(/[\\d.]+/g);
      if (a && (a.length < 4 || Number(a[3]) > 0.9)) return bg;
      n = n.parentElement;
    }
    return getComputedStyle(document.body).backgroundColor;
  };
  window.__contrast = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const fg = getComputedStyle(el).color;
    const bg = window.__flatten(el);
    const l1 = window.__lum(fg), l2 = window.__lum(bg);
    const hi = Math.max(l1,l2), lo = Math.min(l1,l2);
    return { ratio: +(((hi+0.05)/(lo+0.05)).toFixed(2)), fg, bg };
  };
`;
await ev(CONTRAST_FN);

// Text that must stay readable in either theme.
const TARGETS = [
  ['.head-v', 'headline number'],
  ['.c-l', 'card label'],
  ['.c-v', 'card value'],
  ['.drive-sub', 'sidebar subtext'],
  ['.nav-i.on', 'active nav item'],
  ['.setrow b', 'settings label'],
  ['.setrow i', 'settings sublabel'],
  ['.btn', 'primary button'],
];

async function setTheme(v) {
  await ev(`(async () => {
    const s = document.getElementById('setTheme');
    s.value = ${JSON.stringify(v)};
    s.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 400));
    return document.documentElement.getAttribute('data-theme');
  })()`);
  await wait(250);
  return ev(`document.documentElement.getAttribute('data-theme')`);
}

// Make sure the settings view is showing so its rows are measurable.
await ev(`document.querySelector('[data-view="settings"]').click()`);
await wait(350);

console.log('theme control:');
const applied = await setTheme('light');
check('light theme applies to the root', applied === 'light', applied);

const bgLight = await ev(`getComputedStyle(document.body).backgroundColor`);
check('light canvas is actually light', await ev(`window.__lum(getComputedStyle(document.body).backgroundColor) > 0.6`), bgLight);

console.log('\nlight theme contrast (WCAG AA needs 4.5 for body text):');
const lightResults = {};
for (const [sel, label] of TARGETS) {
  const r = await ev(`window.__contrast(${JSON.stringify(sel)})`);
  if (!r) { console.log(`  --   ${label} (not present)`); continue; }
  lightResults[sel] = r.ratio;
  // 3.0 is the large-text floor; the big headline number qualifies.
  const floor = sel === '.head-v' || sel === '.c-v' ? 3.0 : 4.5;
  check(`${label} ${r.ratio}:1`, r.ratio >= floor, r.ratio < floor ? `needs ${floor}` : '');
}

// The accent must stay the same indigo family, not drift to another hue.
const accentLight = await ev(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`);
await setTheme('dark');
const accentDark = await ev(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`);

const hueOf = (hex) => {
  const n = hex.replace('#', '');
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return Math.round(h * 60 + 360) % 360;
};
const dh = Math.abs(hueOf(accentLight) - hueOf(accentDark));
console.log(`\nbrand consistency:`);
check('accent keeps its hue across themes', dh <= 12, `${accentDark} -> ${accentLight} (${dh}deg apart)`);

console.log('\ndark theme contrast:');
for (const [sel, label] of TARGETS) {
  const r = await ev(`window.__contrast(${JSON.stringify(sel)})`);
  if (!r) continue;
  const floor = sel === '.head-v' || sel === '.c-v' ? 3.0 : 4.5;
  check(`${label} ${r.ratio}:1`, r.ratio >= floor, r.ratio < floor ? `needs ${floor}` : '');
}

// No rule may still be pinned to a literal colour below the token block.
console.log('\ntoken discipline:');
const literals = await ev(`(async () => {
  const out = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const r of rules) {
      if (!r.style) continue;
      const sel = r.selectorText || '';
      if (sel === ':root' || sel.includes('[data-theme')) continue;
      for (const prop of ['color','background-color','border-color','background']) {
        const v = r.style.getPropertyValue(prop);
        if (/#[0-9a-f]{3,8}\\b|rgba?\\(/i.test(v) && !v.includes('var(')) {
          out.push(sel + ' { ' + prop + ': ' + v.trim() + ' }');
        }
      }
    }
  }
  return out;
})()`);
check('no hardcoded colours outside the token block', literals.length === 0, literals.length ? `${literals.length} found` : '');
literals.slice(0, 8).forEach((l) => console.log('       ' + l));

// Restore whatever the user had.
await setTheme('system');

console.log('');
console.log(fail ? `${fail} check(s) failed` : 'light theme OK');
ws.close();
process.exit(fail ? 1 : 0);
