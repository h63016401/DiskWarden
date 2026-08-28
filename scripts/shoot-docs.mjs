// Capture the README screenshots in a given language.
//   node scripts/shoot-docs.mjs        -> zh-TW into docs/img
//   DW_LANG=en node scripts/shoot-docs.mjs -> English into docs/img/en
//
// Clicking a background Electron window through the OS proved unreliable, so
// this drives the renderer over CDP instead.

import { WebSocket } from 'ws';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PORT = Number(process.env.DW_CDP_PORT || 9333);
const LANG = process.env.DW_LANG || 'zh-TW';
const OUT = LANG === 'en' ? join('docs', 'img', 'en') : join('docs', 'img');
mkdirSync(OUT, { recursive: true });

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

async function shoot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(OUT, `${name}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  ${file}`);
}

// Pin the language for this run.
await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(400);
await evaluate(`(async () => {
  const sel = document.getElementById('setLang');
  sel.value = ${JSON.stringify(LANG)};
  sel.dispatchEvent(new Event('change'));
})()`);
await wait(1400);

console.log(`capturing (${LANG}):`);

for (const view of ['overview', 'docker', 'windows', 'settings']) {
  await evaluate(`document.querySelector('[data-view="${view}"]').click()`);
  await wait(700);
  await shoot(view);
}

// Confirmation dialog: select a couple of safe entries and open it.
await evaluate(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
const picked = await evaluate(`
  (() => {
    // Rows use a custom .chk span, not a native checkbox, and the whole row is
    // the click target.
    const safe = [...document.querySelectorAll('.row')]
      .filter((r) => r.querySelector('.tag.safe'))
      .slice(0, 3);
    safe.forEach((r) => r.click());
    return safe.length;
  })()
`);
await wait(500);
await evaluate(`document.getElementById('btnClean').click()`);

// The dialog is filled in after an IPC round-trip; poll rather than guess.
let ready = false;
for (let i = 0; i < 40; i += 1) {
  ready = await evaluate(
    `!document.getElementById('confirm').hidden && document.getElementById('cBody').innerHTML.length > 40`
  );
  if (ready) break;
  await wait(250);
}
if (!ready) {
  console.error(`  confirm dialog never appeared (selected ${picked} items)`);
  ws.close();
  process.exit(1);
}
await wait(400);
await shoot('confirm');

// Leave the app clean: dismiss and clear the selection.
await evaluate(`document.getElementById('cNo').click()`);
await wait(300);
await evaluate(`document.getElementById('btnSelNone')?.click()`);

ws.close();
process.exit(0);
