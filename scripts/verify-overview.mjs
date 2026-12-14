// Drive the overview and settings pages over CDP: developer-cache rows, the
// per-image Docker rows, the "what's inside" report on a virtual disk, the
// update check and the reclaimed-space log. Everything here comes from a real
// scan of this machine, so checks that need Docker are skipped (not failed)
// when it is not running.

import { WebSocket } from 'ws';

const PORT = Number(process.env.DW_CDP_PORT || 9444);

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
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + expr.slice(0, 70));
  return r.result.value;
}

const problems = [];
const check = (name, cond, extra = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) problems.push(name);
};
const skip = (name, why) => console.log(`  skip ${name}  (${why})`);

// --- wait for the first scan ------------------------------------------------
let rows = 0;
for (let i = 0; i < 240; i += 1) {
  rows = await ev(`document.querySelectorAll('#list .row').length`);
  if (rows > 0) break;
  await wait(500);
}
check('first scan produced rows', rows > 0, `${rows} rows`);

// --- developer caches --------------------------------------------------------
console.log('\ndeveloper caches:');
const dev = await ev(`(() => {
  const items = (window.__dwScan = null, []);
  const groups = [...document.querySelectorAll('#list .group-h')].map((g) => g.textContent.trim());
  const names = [...document.querySelectorAll('#list .r-name')].map((e) => e.textContent.trim());
  const cards = [...document.querySelectorAll('#cards .c-l')].map((e) => e.textContent.trim());
  return { groups, names, cards };
})()`);
// At least npm or pip exists on any machine that builds this project.
const devNames = dev.names.filter((n) => /npm|pip|uv |Gradle|NuGet|VS Code|pnpm|Yarn|Cargo|Maven|Go /i.test(n));
check('developer cache rows present', devNames.length > 0, devNames.slice(0, 4).join(', '));
check('developer caches have their own group header', dev.groups.length >= 2, dev.groups.join(' / '));
check('developer caches have a summary card', dev.cards.some((c) => /開發|Developer/i.test(c)), dev.cards.join(' / '));
check('no raw keys in item names', !dev.names.some((n) => /^item\./.test(n)));

// --- docker per image --------------------------------------------------------
console.log('\ndocker images:');
// A fresh Windows runner can have Docker installed with no unused images.
// Verify real image rows when present and always exercise two known rows.
const dock = await ev(`(() => {
  const original=state.scan;
  const read=()=>[...document.querySelectorAll('#list [data-id^="docker.image:"] .r-det')].map(e=>e.textContent);
  const expected=original.items.filter(i=>i.id.startsWith('docker.image:')).length;
  const rows=read();
  const aggregate=!!document.querySelector('#list [data-id="docker.images.unused"]');
  const items=['123456789abc','abcdef012345'].map(id=>({
    id:'docker.image:'+id, name:'sample:'+id, group:'docker', risk:'review', size:1048576,
    detailKey:'item.docker.image.d',detailVars:{id,created:'today',shared:'1MB'}
  }));
  try {
    applyScan({...original,items});
    return {expected,rows,aggregate,sample:read()};
  } finally {applyScan(original);}
})()`);
const translated=s=>/shared with other images|與其他映像共用/.test(s);
check('unused images listed one per row',dock.rows.length===dock.expected && dock.rows.every(translated),`${dock.expected} live images`);
check('unused image descriptions render on an empty host',dock.sample.length===2 && dock.sample.every(translated));
check('no aggregate unused images row when per-image rows exist',!dock.expected || !dock.aggregate);

// --- what's inside a virtual disk -------------------------------------------
console.log('\nvirtual disk inside:');
const hasInside = await ev(`!!document.querySelector('#list [data-inside]')`);
if (!hasInside) {
  skip('inside report', 'no running distro to ask');
} else {
  const inside = await ev(`(async () => {
    document.querySelector('#list [data-inside]').click();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // The report runs du inside the distro; give it up to two minutes.
    for (let i = 0; i < 240; i += 1) {
      await wait(500);
      if (document.querySelectorAll('#cBody .inside-row').length || document.querySelector('#cBody .c-warn')) break;
    }
    const rows = [...document.querySelectorAll('#cBody .inside-row')].map((r) => r.textContent.trim());
    const out = { shown: !document.getElementById('confirm').hidden, rows: rows.length,
                  first: rows[0] || '', warn: document.querySelector('#cBody .c-warn')?.textContent || '',
                  noCancel: document.getElementById('cNo').hidden,
                  rowSel: !!document.querySelector('#list .row.sel') };
    document.getElementById('cYes').click();
    out.closed = document.getElementById('confirm').hidden;
    out.cancelBack = !document.getElementById('cNo').hidden;
    return out;
  })()`);
  check('inside dialog opened', inside.shown);
  check('inside dialog lists folders with sizes', inside.rows > 0 && /\d/.test(inside.first), inside.first.slice(0, 60) || inside.warn);
  check('info dialog has no Cancel button', inside.noCancel);
  check('clicking the inside button did not tick the row', !inside.rowSel);
  check('dialog closes and restores Cancel for later confirms', inside.closed && inside.cancelBack);
}

// --- settings: update check + clean log --------------------------------------
console.log('\nsettings:');
await ev(`document.querySelector('[data-view="settings"]').click()`);
await wait(400);
const settings = await ev(`(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { updToggle: !!document.getElementById('setUpdates'),
                versionBefore: document.getElementById('setVersionText').textContent };
  document.getElementById('btnCheckUpdate').click();
  for (let i = 0; i < 60; i += 1) {
    await wait(500);
    const s = document.getElementById('setVersionText').textContent;
    if (s && !/Checking|檢查中/.test(s)) break;
  }
  out.versionAfter = document.getElementById('setVersionText').textContent;
  out.pillHidden = document.getElementById('updatePill').hidden;
  out.pillText = document.getElementById('updatePill').textContent;
  out.logHidden = document.getElementById('cleanLog').hidden;
  out.logRows = document.querySelectorAll('#histList .cleanlog-row').length;
  out.logTotal = document.getElementById('histTotal').textContent;
  return out;
})()`);
check('update toggle exists', settings.updToggle);
check('version line filled after a check', /\d+\.\d+\.\d+/.test(settings.versionAfter), settings.versionAfter);
check('version line is not a raw key', !/^set\./.test(settings.versionAfter));
// The pill and the line must agree: a pill without "newer" text is a bug.
const saysNewer = /available|有新版/.test(settings.versionAfter);
check('update pill matches the version line', settings.pillHidden === !saysNewer, settings.pillHidden ? 'no pill' : settings.pillText);
check('clean log is visible with a total',!settings.logHidden && settings.logRows>0 && /\d/.test(settings.logTotal),settings.logTotal);
check('skipped files and processed items are distinct',await ev(`document.querySelector('#histList .cleanlog-row').textContent.includes(window.DW.t('repair.skipCount',{n:5}))`));

// --- console ---------------------------------------------------------------
console.log('\nconsole:');
const real = logs.filter((l) => !/Autofill|DevTools|Network service/i.test(l));
check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));

console.log('');
if (problems.length) {
  console.log('FAILED: ' + problems.join(', '));
  ws.close();
  process.exit(1);
}
console.log('overview + settings OK');
ws.close();
process.exit(0);
