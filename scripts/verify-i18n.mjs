// Drive the running app over CDP and prove the language switch really works.
//
// The interesting failure this catches: a string that was never wired to the
// catalogue still renders, but renders as its raw key ("head.reclaimable") or
// stays stuck in the previous language. Both look fine to a screenshot at a
// glance, so we assert on the DOM text instead of eyeballing it.

import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9333);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (!page) {
  console.error('No renderer page found on CDP. Is the app running?');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });

let id = 0;
const pending = new Map();
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + expr.slice(0, 80));
  return r.result.value;
}

/** Every bit of visible text in the window, plus the language the app thinks
 *  it is in. */
const SNAPSHOT = `(() => {
  const vis = [];
  document.querySelectorAll('button, b, i, span, div.head-l, div.c-l, div.r-name, div.r-det, option')
    .forEach((el) => {
      if (el.offsetParent === null && el.tagName !== 'OPTION') return;
      const s = (el.textContent || '').trim();
      if (s) vis.push(s);
    });
  return { lang: document.documentElement.lang, texts: vis };
})()`;

// A raw key leaking into the UI looks like "head.reclaimable" — lowercase
// dotted ASCII with no spaces. Real copy never looks like that.
const looksLikeKey = (s) => /^[a-z][a-zA-Z]*(\.[a-zA-Z]+){1,3}$/.test(s);

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(s);

async function setLang(code) {
  await evaluate(`(async () => {
    const sel = document.getElementById('setLang');
    sel.value = ${JSON.stringify(code)};
    sel.dispatchEvent(new Event('change'));
  })()`);
  await wait(1200);
}

const problems = [];

// The checks below read the item list, which only exists once the first scan
// has landed. That used to take ~5 s and happened to finish before the first
// check; with the developer caches in the scan it no longer does, so wait for
// it instead of relying on timing.
for (let i = 0; i < 180; i += 1) {
  const rows = await evaluate(`document.querySelectorAll('.row').length`);
  if (rows > 0) break;
  await wait(500);
}

// --- default (system) -------------------------------------------------------
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(400);
const settingsLang = await evaluate(`document.getElementById('setLang').value`);
console.log(`default language setting : ${settingsLang}`);

await evaluate(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
const system = await evaluate(SNAPSHOT);
const resolved = await evaluate('window.dw.getSettings().then(s=>s.resolvedLang)');
console.log(`system locale resolved to: ${system.lang}`);
if (settingsLang !== 'system' || !['en','zh-TW'].includes(resolved) || resolved !== system.lang)
  problems.push('initial language does not match the resolved system locale');
if (system.texts.some(looksLikeKey)) problems.push('raw keys in default view');

// Exercise the same Chinese → English → Chinese transitions on every host.
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await setLang('zh-TW');
await evaluate(`document.querySelector('[data-view="overview"]').click()`);
const zh = await evaluate(SNAPSHOT);
if (zh.lang !== 'zh-TW' || !zh.texts.some(hasCJK) || zh.texts.some(looksLikeKey))
  problems.push('failed to render Traditional Chinese');

// --- switch to English ------------------------------------------------------
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(300);
await setLang('en');
// The trend chart is drawn from history and only on demand, so paint it before
// checking — a language switch has to reach it too, and it was the one surface
// that kept its old-language label when this check did not exist.
await evaluate(`window.DWAnalyze && window.DWAnalyze.paintTrend()`);
await wait(600);
await evaluate(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
const en = await evaluate(SNAPSHOT);
console.log(`after switching to en    : ${en.lang}`);

if (en.lang !== 'en') problems.push('failed to switch to English');
const enKeys = en.texts.filter(looksLikeKey);
if (enKeys.length) problems.push(`raw keys after switching to en: ${enKeys.join(', ')}`);

// The whole point of keys-on-the-wire: scanner data repaints without a rescan.
// Language names in the picker are deliberately shown in their own script
// ("繁體中文"), so they are not stale-translation evidence.
const langNames = new Set((await evaluate(
  `[...document.getElementById('setLang').options].map(o=>o.textContent.trim())`
)) || []);
const leftoverCJK = en.texts.filter((s) => hasCJK(s) && !langNames.has(s));
if (leftoverCJK.length) {
  problems.push(`Chinese text left after switching to English: ${leftoverCJK.slice(0, 8).join(' | ')}`);
}

// Check the item list specifically — that data came from the scanner, so it is
// the part that proves keys (not finished strings) crossed the IPC boundary.
const enRows = await evaluate(
  `[...document.querySelectorAll('.r-name')].slice(0,6).map(e=>e.textContent.trim())`
);
console.log('english item rows        :', JSON.stringify(enRows));
if (!enRows.length) problems.push('no item rows rendered in English');

// --- switch back ------------------------------------------------------------
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(300);
await setLang('zh-TW');
await evaluate(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
const back = await evaluate(SNAPSHOT);
const zhRows = await evaluate(
  `[...document.querySelectorAll('.r-name')].slice(0,6).map(e=>e.textContent.trim())`
);
console.log(`after switching back     : ${back.lang}`);
console.log('chinese item rows       :', JSON.stringify(zhRows));
if (back.texts.filter(looksLikeKey).length) problems.push('raw keys after switching back');
if (!zhRows.some(hasCJK)) problems.push('item rows did not return to Chinese');

// Restore the system default so the app is left as a user would find it.
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(300);
await setLang('system');
if ((await evaluate(SNAPSHOT)).lang !== resolved) problems.push('system language not restored');

console.log('');
if (problems.length) {
  console.log('FAILED:');
  for (const p of problems) console.log('  - ' + p);
  ws.close();
  process.exit(1);
}
console.log('i18n OK: both languages render, no raw keys, no stale strings.');
ws.close();
process.exit(0);
