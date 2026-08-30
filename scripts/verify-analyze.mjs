// Exercise the analyze view over CDP: switch to it, run a real scan on a
// folder, and assert on the DOM. Screenshots alone would not catch a sunburst
// that rendered zero segments or a list that stayed empty.

import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9555);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
if (!page) {
  console.error('No renderer page found. Is the app running?');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });

let id = 0;
const pending = new Map();
const logs = [];
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    logs.push(m.params.args.map((a) => a.value || a.description || '').join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION: ' + (m.params.exceptionDetails?.exception?.description || ''));
  }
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

await send('Runtime.enable');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function ev(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + expr.slice(0, 70));
  return r.result.value;
}

const problems = [];
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) problems.push(name);
};

// --- the view exists and wires up -------------------------------------------
await ev(`document.querySelector('[data-view="analyze"]').click()`);
await wait(600);
check('analyze view is visible', await ev(`!!document.querySelector('#view-analyze.on')`));
check('empty state shown before a scan', await ev(`!document.getElementById('anEmpty').hidden`));
check('DW helpers exposed', await ev(`!!(window.DW && window.DW.t && window.DW.bytes)`));
check('sunburst global loaded', await ev(`!!(window.Sunburst && window.Sunburst.renderSunburst)`));

// --- run a real scan --------------------------------------------------------
// Drive the IPC directly; the folder picker is a native dialog we cannot click.
const target = await ev(`(async () => {
  const p = 'C:\\\\Users\\\\how\\\\Documents\\\\GitHub\\\\DiskWarden';
  return p;
})()`);
console.log(`\nscanning ${target}`);

await ev(`(async () => {
  const res = await window.dw.analyzeStart(${JSON.stringify(target)}, 4);
  window.__scan = res;
  return res.ok;
})()`);
await wait(400);

const stats = await ev(`window.__scan && window.__scan.stats`);
check('scan returned stats', !!stats, stats ? `${stats.files} files in ${stats.ms}ms` : '');
check('scan found bytes', (stats?.bytes || 0) > 0);

// Feed the scan through the view's OWN paint path. Asserting on a chart built
// inside the test would prove the geometry works and nothing about whether the
// view ever draws it — which is the failure that actually reaches a user.
//
// window.dw is a frozen contextBridge object, so stubbing pickFolder to avoid
// the native dialog silently does nothing; call the view's runScan directly.
await ev(`window.DWAnalyze.runScan(${JSON.stringify(target)})`);

// Wait for the view to finish painting rather than guessing a duration.
let painted = false;
for (let i = 0; i < 60; i += 1) {
  await wait(500);
  painted = await ev(`!document.getElementById('anGrid').hidden
    && document.querySelectorAll('#sunWrap .sun-seg').length > 0`);
  if (painted) break;
}
check('view painted the chart itself', painted);

const ui = await ev(`(() => ({
  segs: document.querySelectorAll('#sunWrap .sun-seg').length,
  folders: document.querySelectorAll('#anFolders .an-row').length,
  files: document.querySelectorAll('#anFiles .an-row').length,
  crumbs: document.querySelectorAll('#anCrumbs .crumb').length,
  centre: document.getElementById('sunCSize').textContent,
  total: document.getElementById('anTotal').textContent,
}))()`);
check('folder list populated', ui.folders > 0, `${ui.folders} rows`);
check('largest-files list populated', ui.files > 0, `${ui.files} rows`);
check('breadcrumb shows the root', ui.crumbs > 0);
check('centre readout filled', /\d/.test(ui.centre), ui.centre);
check('header total filled', /\d/.test(ui.total), ui.total);

// Drill into the biggest child and confirm the chart follows.
const drill = await ev(`(() => {
  const before = document.getElementById('sunCName').textContent;
  const row = document.querySelector('#anFolders .an-row');
  if (!row) return { ok: false };
  row.click();
  return { before, after: document.getElementById('sunCName').textContent,
           crumbs: document.querySelectorAll('#anCrumbs .crumb').length };
})()`);
check('drill-down changes focus', drill.ok !== false && drill.before !== drill.after,
  `${drill.before} -> ${drill.after}`);
check('breadcrumb grew after drill', (drill.crumbs || 0) > ui.crumbs);

console.log('\nsunburst geometry from real data:');
const segInfo = await ev(`(() => {
  const svg = window.Sunburst.renderSunburst(window.__scan.root, { size: 380, rings: 3, fmt: (n) => String(n) });
  const segs = svg.querySelectorAll('.sun-seg');
  const bad = [...segs].filter(p => /NaN|Infinity/.test(p.getAttribute('d')));
  return { count: segs.length, bad: bad.length,
           firstD: segs[0] ? segs[0].getAttribute('d').slice(0, 40) : '' };
})()`);
check('sunburst produced segments', segInfo.count > 0, `${segInfo.count} segments`);
check('no NaN/Infinity in any arc', segInfo.bad === 0);

// --- duplicates -------------------------------------------------------------
console.log('\nduplicate detection:');
const dup = await ev(`(async () => {
  const r = await window.dw.findDuplicates();
  return { ok: r.ok, groups: (r.groups || []).length, wasted: r.wasted || 0 };
})()`);
check('duplicate scan ran', dup.ok === true, `${dup.groups} groups, ${dup.wasted} bytes`);

// --- trend ------------------------------------------------------------------
console.log('\ntrend chart:');
await ev(`window.DWAnalyze.paintTrend()`);
await wait(500);
const trend = await ev(`(() => {
  const box = document.getElementById('trendBox');
  const line = document.querySelector('.trend-line');
  return { shown: !box.hidden, hasPath: !!line,
           d: line ? line.getAttribute('d').slice(0, 30) : '',
           nan: line ? /NaN/.test(line.getAttribute('d')) : false };
})()`);
check('trend rendered', trend.shown && trend.hasPath, trend.d);
check('trend path has no NaN', !trend.nan);

// --- reduced motion ---------------------------------------------------------
console.log('\naccessibility:');
await send('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
});
await wait(300);
const rm = await ev(`(() => {
  const el = document.querySelector('.an-row') || document.querySelector('.row');
  if (!el) return { dur: 'no-row' };
  return { dur: getComputedStyle(el).animationDuration };
})()`);
// Chrome reports the collapsed .001ms as "1e-06s", so compare numerically
// rather than pattern-matching a string form that varies.
const durSec = parseFloat(rm.dur) || 0;
check('reduced motion collapses animation', durSec < 0.01, String(rm.dur));
await send('Emulation.setEmulatedMedia', { features: [] });

// --- console errors ---------------------------------------------------------
console.log('\nconsole:');
const real = logs.filter((l) => !/Autofill|DevTools|Network service/i.test(l));
check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));

console.log('');
if (problems.length) {
  console.log('FAILED: ' + problems.join(', '));
  ws.close();
  process.exit(1);
}
console.log('analyze view OK');
ws.close();
process.exit(0);
