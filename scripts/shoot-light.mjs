// Shoot the light theme for a visual check. Numbers pass and a screen can
// still look wrong, so this exists to be looked at.

import { WebSocket } from 'ws';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.DW_CDP_PORT || 9555);
const OUT = process.env.DW_SHOT_DIR || 'dist/local-screens/light';
fs.mkdirSync(OUT, { recursive: true });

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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shoot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(OUT, `${name}.png`);
  fs.writeFileSync(p, Buffer.from(data, 'base64'));
  console.log('  ' + p);
};

// Force light regardless of the OS setting.
await ev(`(async () => {
  const s = document.getElementById('setTheme');
  s.value = 'light';
  s.dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 500));
})()`);
await wait(500);

await ev(`document.querySelector('[data-view="overview"]').click()`);
await wait(600);
await shoot('overview');

await ev(`document.querySelector('[data-view="settings"]').click()`);
await wait(500);
await shoot('settings');

// The analyze view holds the sunburst, which draws its own colours.
await ev(`document.querySelector('[data-view="analyze"]').click()`);
await wait(400);
await ev(`window.DWAnalyze.runScan(${JSON.stringify(process.cwd())})`);
for (let i = 0; i < 60; i += 1) {
  const ready = await ev(`(() => {
    const g = document.getElementById('anGrid');
    return g && !g.hidden && document.querySelectorAll('#sunWrap .sun-seg').length > 0;
  })()`);
  if (ready) break;
  await wait(500);
}
await wait(700);
await shoot('analyze');

// Progress dialog, so the live status line and indeterminate bar are captured.
await ev(`(() => {
  document.getElementById('overlay').hidden = false;
  document.getElementById('pTitle').textContent = window.DW.t('log.compactStart');
  document.getElementById('pBar').classList.add('bar-indet');
  document.getElementById('pLive').hidden = false;
  document.getElementById('pLiveText').textContent =
    window.DW.t('compact.step.compacting', { name: 'docker_data.vhdx', i: 1, n: 2 });
  document.getElementById('pLiveTime').textContent = '2:17';
  document.getElementById('pLog').textContent =
    window.DW.t('compact.step.stopping-docker') + '\\n' +
    window.DW.t('compact.step.stopping-wsl') + '\\n' +
    window.DW.t('compact.step.wsl-stopped');
  return true;
})()`);
await wait(400);
await shoot('progress');
await ev(`(() => {
  document.getElementById('overlay').hidden = true;
  document.getElementById('pBar').classList.remove('bar-indet');
})()`);

// Leave the app on whatever the user configured.
await ev(`(async () => {
  const s = document.getElementById('setTheme');
  s.value = 'system';
  s.dispatchEvent(new Event('change'));
})()`);

ws.close();
console.log('done');
