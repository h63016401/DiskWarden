// Capture the analyze view in one language, after a real scan.
//   DW_LANG=en node scripts/shoot-analyze.mjs
import { WebSocket } from 'ws';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const PORT = Number(process.env.DW_CDP_PORT || 9555);
const LANG = process.env.DW_LANG || 'zh-TW';
// Real scans can reveal private paths. Only the fixture renderer writes docs/img.
const OUT = join('dist', 'local-screens', LANG === 'en' ? 'en' : 'zh-TW');
mkdirSync(OUT, { recursive: true });

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (!page) { console.error('no page'); process.exit(1); }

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
const ev = async (e) => (await send('Runtime.evaluate', {
  expression: e, returnByValue: true, awaitPromise: true,
})).result?.value;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Pin language.
await ev(`document.querySelector('[data-view="settings"]').click()`);
await wait(400);
await ev(`(async()=>{const s=document.getElementById('setLang');s.value=${JSON.stringify(LANG)};s.dispatchEvent(new Event('change'));})()`);
await wait(1200);

// Scan a folder with a rich tree so the chart has something to show.
await ev(`document.querySelector('[data-view="analyze"]').click()`);
await wait(400);
await ev(`window.DWAnalyze.runScan(${JSON.stringify(process.env.USERPROFILE + '\\Documents\\GitHub')})`);

for (let i = 0; i < 60; i += 1) {
  await wait(500);
  const ready = await ev(`!document.getElementById('anGrid').hidden && document.querySelectorAll('#sunWrap .sun-seg').length>0`);
  if (ready) break;
}
await wait(900);

const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`  ${join(OUT, name)}.png`);
};

console.log(`capturing analyze (${LANG}):`);
await shot('analyze');

// Duplicates tab, with results.
await ev(`document.querySelector('[data-antab="dupes"]').click()`);
await wait(400);
await ev(`document.getElementById('btnFindDupes').click()`);
for (let i = 0; i < 80; i += 1) {
  await wait(500);
  const done = await ev(`!document.getElementById('btnFindDupes').disabled`);
  if (done) break;
}
await wait(700);
await shot('duplicates');

// The pinned language is persisted; restore the system default on the way out.
await ev(`(async()=>{const s=document.getElementById('setLang');s.value='system';s.dispatchEvent(new Event('change'));})()`);
await wait(600);

ws.close();
process.exit(0);
