// Capture one PNG per view for the README, driving the running app over CDP.
// Clicking a background Electron window through the OS proved unreliable;
// this asks the renderer to switch views directly, which is deterministic.
//
// Usage: node scripts/shoot-docs.mjs   (app must be running with
//        --remote-debugging-port=9222)

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9333);
const OUT = join(process.cwd(), 'docs', 'img');
mkdirSync(OUT, { recursive: true });

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (!page) {
  console.error('No DiskWarden page found. Targets:', targets.map((t) => t.url));
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result);
    pending.delete(msg.id);
  }
});

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });

const evaluate = (expression) =>
  send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });

const shoot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'));
  console.log(`  docs/img/${name}.png`);
};

await new Promise((r) => ws.on('open', r));
await send('Page.enable');
await send('Runtime.enable');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Give the initial scan time to land so the shots show real numbers.
await wait(6000);

console.log('capturing:');
await shoot('overview');

await evaluate(`document.querySelector('[data-view="docker"]').click()`);
await wait(700);
await shoot('docker');

await evaluate(`document.querySelector('[data-view="windows"]').click()`);
await wait(700);
await shoot('windows');

await evaluate(`document.querySelector('[data-view="settings"]').click()`);
await wait(700);
await shoot('settings');

// Confirmation dialog: select a couple of safe entries and open it.
await evaluate(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
const picked = await evaluate(`
  (() => {
    const rows = [...document.querySelectorAll('.row')];
    const safe = rows.filter(r => r.querySelector('.tag.safe'));
    safe.slice(0, 2).forEach(r => r.click());
    return document.querySelectorAll('.chk.on').length;
  })()
`);
console.log(`  (selected ${picked?.result?.value ?? '?'} rows)`);
await wait(600);
await evaluate(`document.getElementById('btnClean').click()`);

// The dialog builds asynchronously: startClean() awaits restartRisk() over IPC
// before it un-hides #confirm, so poll for it instead of guessing a delay.
for (let i = 0; i < 40; i++) {
  const r = await evaluate(`document.getElementById('confirm').hidden === false`);
  if (r?.result?.value === true) break;
  await wait(250);
}
await wait(400);
await shoot('confirm');

// Leave the app on a clean overview with nothing selected.
await evaluate(`document.getElementById('cNo').click()`);
await wait(400);
await evaluate(`document.getElementById('btnSelNone').click()`);

ws.close();
console.log('done');
