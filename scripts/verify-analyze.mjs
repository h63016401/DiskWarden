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
const target = process.cwd();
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
// Read the exact measurement rendered in this pass. Concurrent builds can
// legitimately change the working tree between two independent scans.
await ev(`(async()=>{
  await window.DWAnalyze.runScan(${JSON.stringify(target)});
  const current=await window.dw.analyzeSubtree(${JSON.stringify(target)},0);
  window.__renderedAllocated=current.node.allocated;
})()`);

// Wait for the view to finish painting rather than guessing a duration.
let painted = false;
for (let i = 0; i < 60; i += 1) {
  await wait(500);
  painted = await ev(`!document.getElementById('anGrid').hidden
    && document.querySelectorAll('#sunWrap .sun-seg').length > 0`);
  if (painted) break;
}
check('view painted the chart itself', painted);
check('Received completed branches during the walk',await ev("document.querySelectorAll('#batchRows details').length>0"));
check('Two snapshots available for the same volume',await ev("document.querySelector('#snapFrom').options.length>0 && !!document.querySelector('#snapTo').value"));
await ev(`document.getElementById('nameSnap').click(); document.getElementById('snapText').value='Build A';document.getElementById('saveSnapshot').click()`);
await wait(350);
check('Named latest snapshot',await ev("document.querySelector('#snapTo').selectedOptions[0].text==='Build A'"));
await ev("document.querySelector('[data-mode=allocated]').click()");
await wait(250);
check('Size on disk has its own chart total',await ev("document.getElementById('anTotal').textContent===window.DW.bytes(window.__renderedAllocated)"));
await ev("document.querySelector('[data-mode=logical]').click()");
await wait(150);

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

// Keep this branch stable even when dist contains several Windows builds.
const drill = await ev(`(() => {
  const before = document.getElementById('sunCName').textContent;
  const row = [...document.querySelectorAll('#anFolders .an-row')]
    .find(r=>r.querySelector('.an-row-name').firstChild.textContent==='node_modules');
  if (!row) return { ok: false };
  row.click();
  return { before, after: document.getElementById('sunCName').textContent,
           crumbs: document.querySelectorAll('#anCrumbs .crumb').length };
})()`);
check('drill-down changes focus', drill.ok !== false && drill.before !== drill.after,
  `${drill.before} -> ${drill.after}`);
check('breadcrumb grew after drill', (drill.crumbs || 0) > ui.crumbs);

// Past the levels the main process shipped. The renderer gets 4 levels; this
// repo's node_modules goes 8+ deep, so following the fixture path all the
// way down has to cross that boundary and fetch the rest — or it stops at a
// folder that says "no subfolders" while plainly having them, which is the
// bug this guards.
console.log('\ndeep drill-down:');
const deep = await ev(`(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const crumbs = () => document.querySelectorAll('#anCrumbs .crumb').length;
  // Following the biggest folder is no good: electron/dist is the heaviest
  // branch and its two subfolders are flat. Steer by name down a path that is
  // known to be eight deep instead. The drill above already left the focus on
  // node_modules, so the route starts one level below it.
  const route = ['app-builder-lib', 'node_modules', '@electron', 'get',
                 'node_modules', 'fs-extra', 'lib'];
  let steps = 0;
  for (const seg of route) {
    const row = [...document.querySelectorAll('#anFolders .an-row')]
      .find((r) => r.querySelector('.an-row-name').textContent === seg);
    if (!row) break;
    const before = crumbs();
    row.click();
    for (let t = 0; t < 20 && crumbs() === before; t += 1) await wait(100);
    if (crumbs() === before) break;
    steps += 1;
  }
  return { steps, want: route.length, crumbs: crumbs(),
           path: document.querySelector('#anCrumbs .crumb.here')?.title || '',
           rows: document.querySelectorAll('#anFolders .an-row').length,
           segs: document.querySelectorAll('#sunWrap .sun-seg').length };
})()`);
check('drilled past the 4 shipped levels', deep.steps === deep.want,
  `${deep.steps}/${deep.want} steps, ${deep.crumbs} crumbs -> ${deep.path}`);
check('deep focus has its own folders and chart', deep.rows > 0 && deep.segs > 0,
  `${deep.rows} rows, ${deep.segs} segments`);

const sub = await ev(`(async () => {
  const r = await window.dw.analyzeSubtree(${JSON.stringify(target + '\\node_modules')}, 2);
  const depthOf = (n) => (n.children.length ? 1 + Math.max(...n.children.map(depthOf)) : 0);
  let cut = 0;
  const walk = (n) => { if (n.more) cut += 1; n.children.forEach(walk); };
  if (r.ok) walk(r.node);
  const bad = await window.dw.analyzeSubtree('Z:\\\\nowhere', 2);
  return { ok: r.ok, depth: r.ok ? depthOf(r.node) : -1, kids: r.ok ? r.node.children.length : 0,
           cut, badOk: bad.ok };
})()`);
check('subtree IPC answers for a known folder', sub.ok && sub.kids > 0, `${sub.kids} children`);
check('subtree honours the requested depth', sub.depth === 2, `depth ${sub.depth}`);
check('cut-off nodes carry the more flag', sub.cut > 0, `${sub.cut} marked`);
check('subtree IPC rejects an unknown path', sub.badOk === false);

// Back to the root so the geometry check below sees the whole tree.
await ev(`document.querySelector('#anCrumbs .crumb').click()`);
await wait(300);

// --- the newer panes --------------------------------------------------------
// Types, project junk and changes all come from the same walk; a pane that
// stayed empty means the data was dropped somewhere between analyzer and DOM.
console.log('\nfile types / project junk / changes / actions:');
const panes = await ev(`(() => {
  const q = (s) => document.querySelectorAll(s).length;
  const typeNames = [...document.querySelectorAll('#anTypes .an-row-name')].map((e) => e.textContent);
  const projNames = [...document.querySelectorAll('#anProjects .an-row-sub')].map((e) => e.textContent);
  return {
    types: q('#anTypes .an-row'),
    typeHasExe: typeNames.some((s) => s.startsWith('.exe')),
    typeKinds: q('#anTypes .kind'),
    restRow: typeNames.some((s) => /other|其他/.test(s)),
    projects: q('#anProjects .an-row'),
    projNodeModules: projNames.some((s) => s.includes('node_modules')),
    projStat: document.getElementById('anProjStat').textContent,
    projBtnDisabled: document.getElementById('btnProjRemove').disabled,
    projBadge: document.querySelector('.an-tab[data-antab="projects"]').dataset.badge,
    changeStat: document.getElementById('anChangeStat').textContent,
    changesPaneText: document.getElementById('anChanges').textContent.trim(),
    rowActs: q('#anFolders .row-acts .icon-btn'),
    fileActs: q('#anFiles .row-acts .icon-btn'),
    crumbActs: q('.crumbs-bar .icon-btn'),
    recentShown: !document.getElementById('anRecent').hidden,
    recentChips: q('#anRecentChips .chip'),
    revealTitle: document.getElementById('btnAnReveal').title,
  };
})()`);
check('file types listed', panes.types > 0, `${panes.types} rows`);
check('.exe is among the types (electron.exe lives here)', panes.typeHasExe);
check('types carry a kind label', panes.typeKinds > 0);
check('types beyond the cut fold into one row', panes.restRow);
check('project junk found node_modules', panes.projects > 0 && panes.projNodeModules, panes.projStat);
check('project remove button disabled with nothing ticked', panes.projBtnDisabled);
check('projects tab shows a count badge', /^\d+$/.test(panes.projBadge || ''), `badge=${panes.projBadge}`);
// This is at least the second analysis of this folder in the run (the raw IPC
// call above wrote a snapshot), so a comparison must exist — even if it says
// nothing changed.
check('changes pane compared against the previous run', panes.changeStat.length > 0, panes.changeStat);
check('changes pane has content', panes.changesPaneText.length > 0);
check('folder rows carry reveal/copy buttons', panes.rowActs >= 2, `${panes.rowActs} buttons`);
check('file rows carry reveal/copy buttons', panes.fileActs >= 2);
check('breadcrumb bar has reveal/copy for the focus', panes.crumbActs === 2);
check('reveal button has a translated tooltip', panes.revealTitle.length > 0 && !/^an\./.test(panes.revealTitle), panes.revealTitle);
check('recent roots painted', panes.recentShown && panes.recentChips > 0, `${panes.recentChips} chips`);

// Copy via the row action must not drill into the folder.
const copy = await ev(`(async () => {
  const before = document.querySelectorAll('#anCrumbs .crumb').length;
  const b = document.querySelector('#anFolders .icon-btn[data-act="copy"]');
  b.click();
  await new Promise((r) => setTimeout(r, 200));
  return { before, after: document.querySelectorAll('#anCrumbs .crumb').length, flashed: b.classList.contains('did') };
})()`);
check('copy-path button does not drill down', copy.before === copy.after);
check('copy-path button flashes a confirmation', copy.flashed);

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

const interaction=await ev(`(async()=>{
  const pending=window.dw.analyzeStart(${JSON.stringify(target)},2);
  const paused=await window.dw.analyzePause(true);
  const resumed=await window.dw.analyzePause(false);
  await window.dw.analyzeCancel();
  const aborted=await pending;
  return paused && !resumed && aborted.cancelled;
})()`);
check('Pause, resume and cancel are wired to the active scan',interaction);
const scope=await ev(`(async()=>{
  DWAnalyze.switchTab('folders');
  const row=Array.from(document.querySelectorAll('#anFolders [data-path]')).find(x=>x.dataset.path.endsWith('src'));
  if(!row) return false;
  row.click();
  await new Promise(r=>setTimeout(r,100));
  document.getElementById('scanBranch').click();
  for(let i=0;i<100 && !document.getElementById('anLive').hidden;i++) await new Promise(r=>setTimeout(r,50));
  const kids=document.querySelectorAll('#anCrumbs .crumb');
  const focused=kids.length>=2 && kids[kids.length-1].title===row.dataset.path;
  await DWAnalyze.runScan(${JSON.stringify(target)},{recall:true});
  return focused && document.querySelector('[data-antab=files]').hidden && !!document.querySelector('#anFolders .an-row');
})()`);
check('Branch rescan preserves navigation and recalled snapshots are read only',scope);

// Use synthetic project folders. The repository itself can contain links
// or a VCS marker that correctly makes a real build folder read-only.
const fixture=JSON.stringify(process.env.DW_TEST_PROFILE+'/project-example');
const tick = await ev(`(async () => {
  await DWAnalyze.runScan(${fixture});
  DWAnalyze.switchTab('projects');
  const rows=[...document.querySelectorAll('#anProjects .an-row')];
  const b=document.getElementById('btnProjRemove');
  const guarded=rows.find(el=>!el.querySelector('.chk'));
  const row=rows.find(el=>el.querySelector('.chk'));
  guarded.click();
  const protectedKept=b.disabled;
  row.click();
  const selected=!b.disabled && /[0-9]/.test(b.textContent);
  b.click();
  for(let i=0;i<100 && document.getElementById('confirm').hidden;i++)await new Promise(r=>setTimeout(r,40));
  const reviewed=!document.getElementById('confirm').hidden;
  if(!reviewed) return {reviewed};
  document.getElementById('cNo').click();
  await new Promise(r=>setTimeout(r,150));
  document.querySelector('#anProjects .chk').closest('.an-row').click();
  return {protectedKept,selected,reviewed,after:b.disabled};
})()`);
check('Project review rejects repositories and cancellation does not remove a project',Object.values(tick).every(Boolean),JSON.stringify(tick));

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
