// Render the shipped UI with fictional fixtures, without starting the application,
// scanning a drive, loading a real profile or exposing any cleanup IPC.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import i18n from '../src/shared/i18n.js';
import insights from '../src/main/insights.js';

const root = path.resolve(import.meta.dirname, '..');
const G = 2 ** 30;
const day = 86400000;
const when = new Date(2026, 11, 12, 10, 24).getTime();
const gb = n => Math.round(n * G);
const drive = { letter: 'C:', total: gb(952), free: gb(186) };
const item = (id, size, risk = 'safe', extra = {}) => ({
  id, group: id.startsWith('win.') ? 'windows' : id.split('.')[0], risk, size: gb(size),
  nameKey: 'item.' + id, detailKey: 'item.' + id + '.d', ...extra,
});
const items = [
  item('docker.buildcache', 8.2, 'safe', { detailVars: { n: 126 } }),
  item('docker.image', 2.4, 'review', { nameKey: null, name: 'demo-api:build',
    detailVars: { id: 'afc2d8ed4053', created: '2026-11-28', shared: '814 MB' } }),
  item('docker.volumes.orphan', 1.2, 'danger'), item('docker.containers.stopped', 0.33, 'review'),
  item('vhdx.dockerData', 13.4, 'safe', { id: 'vhdx:demo', needsAdmin: true,
    detailKey: 'item.vhdx.d', detailVars: { file: '92.8 GB', used: '79.4 GB' },
    fileSize: gb(92.8), usedSize: gb(79.4), inside: true }),
  item('dev.npm', 5.6), item('dev.gradle', 3.8, 'review'), item('dev.pip', 2.7), item('dev.uv', 1.6),
  item('win.update', 3.2, 'safe', { needsAdmin: true }), item('win.temp.user', 2.3),
  item('win.recyclebin', 1.8, 'review'), item('win.temp.system', 0.82), item('win.crashdump', 0.25),
];
const ai = [
  ['Cursor', 'Cache', 2.32, 'cache', 'safe'],
  ['Windsurf', 'Code Cache', 1.42, 'cache', 'safe'],
  ['Codex', 'sessions', 0.82, 'history', 'protected'],
  ['Claude Code', 'file-history', 0.58, 'snapshot', 'protected'],
  ['Gemini CLI', 'history', 0.32, 'history', 'protected'],
  ['Cursor', 'logs', 0.21, 'log', 'review'],
  ['Ollama', 'models', 32.6, 'model', 'info', 'models'],
  ['LM Studio', 'models', 13.2, 'model', 'info', 'models'],
  ['Hugging Face', 'hub', 8.3, 'model', 'info', 'models'],
  ['demo-api', 'playwright-report', 1.8, 'output', 'review', 'projects'],
].map(([tool, leaf, size, kind, risk, group = 'tools'], i) => ({
  id: String(i), tool, path: path.win32.join('C:\\Demo', tool, leaf), size: gb(size), kind, risk,
  group, modified: when - (i === 0 ? 14 : i + 1) * day, reclaimable: risk === 'safe' ? gb(size) : 0,
}));
const increases = [
  ['Ollama', 'ai', 32.6, 8.4], ['docker.buildcache', 'docker', 8.2, 3.6],
  ['dev.npm', 'dev', 5.6, 1.5], ['win.temp.user', 'windows', 2.3, 0.46],
].map(([name, group, size, delta]) => ({
  name, group, size: gb(size), delta: gb(delta), from: when - day, at: when, alert: delta >= 2,
}));
const free = [152,150,148,144,165,167,164,161,159,152,154,151,150,180,178,176,178,175,171,168,163,162,159,172,170,168,164,191,188,186];
const series = {
  points: free.map((n, i) => ({ at: when - (free.length - 1 - i) * day, free: gb(n) })),
  growth: ['docker', 'dev', 'windows'].map((group, i) => ({ group, delta: gb([4.2, 1.3, -0.62][i]) })),
};
const last = ['compact', 'ai', 'manual', 'auto'].map((source, i) => ({
  source, items: [1, 2, 5, 7][i], at: when - [2, 6, 16, 25][i] * day, freed: gb([27, 3, 30, 21][i]),
}));
const history = { runs: 18, total: gb(248), runs30: last.length, freed30: gb(81), last };

function folder(name, contents, parent = 'D:') {
  const location = path.win32.join(parent + '\\', name);
  if (typeof contents === 'number') return { name, path: location, size: gb(contents), files: Math.round(contents * 782) };
  const children = Object.entries(contents).map(([key, value]) => folder(key, value, location)).sort((a,b) => b.size - a.size);
  const sum = key => children.reduce((total, c) => total + c[key], 0);
  return { name, path: location, children, size: sum('size'), files: sum('files') };
}
const tree = folder('Workspace', {
  Projects: { web: { node_modules: 8, dist: 2, src: 1 }, api: { '.venv': 4, tests: 2 }, desktop: 5 },
  Media: { footage: { video: 7, audio: 2 }, exports: 4, assets: 2.4 },
  Models: { vision: 6.1, text: 4.3, embeddings: 0.5 },
  Downloads: { installers: 4, archives: 2.6, other: 1.3 },
  Archives: { releases: 3.2, backups: 1.5 }, Reports: { traces: 1.2, screenshots: 0.8 }, Documents: 1.4,
});
const groups = ['demo-video.mp4', 'sample.zip', 'design.png'].map((name, i) => ({
  size: gb([1.24, 0.46, 0.08][i]), paths: ['Media', 'Downloads'].map(dir => path.win32.join(tree.path, dir, name)),
}));

// Installed in the renderer before its first script. All paths above are display strings.
const apps = [
  ['Orbit Studio','Orbit Labs','4.6.2',3.78],
  ['Pixel Forge','Northwind','5.1.3',2.36],
  ['Waveform','Signal Audio','8.4',1.52],
  ['Luma Desk','Luma Works','2.3',0.86],
  ['Atlas Notes','Atlas Software','6.2',0.51],
  ['Frame Capture','Frame Labs','4.7',0.35],
  ['Ink Editor','Inkworks','2.4.1',0.23],
  ['Boardwalk','Northwind','2.8',0.12],
  ['Relay','Relay Systems','1.8',0.09],
].map(([name,publisher,version,size],i)=>({
  id:String(i),name,publisher,version,size:gb(size),scope:'user',force:true,method:'exe',
  dir:`C:\\Users\\Demo\\AppData\\Local\\Programs\\${name}`,
}));
const leftovers = [
  {kind:'roaming',dir:'C:\\Users\\Demo\\AppData\\Roaming\\Orbit Studio',size:gb(.042),files:148,token:'r'},
  {kind:'local',dir:'C:\\Users\\Demo\\AppData\\Local\\Orbit Studio',size:gb(.56),files:2150,token:'l'},
  {kind:'shared',dir:'C:\\ProgramData\\Orbit Studio',locked:true},
];

function demo(data) {
  const noop = () => {};
  let onStage;
  window.dw = {
    onProgress: noop, onScanUpdate: noop, onNavigate: noop, onAnalyzeProgress: noop,
    onDupProgress: noop, onAIProgress: noop, onScanStage: fn => { onStage = fn; return noop; },
    getCatalogues: async () => data.catalogues, getSettings: async () => data.settings,
    getSchedule: async () => ({ enabled: false }), updateStatus: async () => ({ current: '2.2.0', phase: 'idle' }),
    installedApps: async () => ({ items:data.apps }),
    appUninstall: async () => ({ installed:false, items:data.leftovers }),
    growth: async () => data.growth, onGrowth: noop,
    cleanHistory: async () => data.history, historySeries: async () => data.series,
    scan: async () => {
      if (onStage) { onStage('drive'); onStage('docker'); return new Promise(() => {}); }
      return data.scan;
    },
    aiScan: async () => ({ items: data.ai, errors: [], batch: 'demo', expires: Date.now()+1800000, suggestions: data.suggestions }),
    restartRisk: async () => ['demo-api'],
    analyzeStart: async () => data.analysis, findDuplicates: async () => data.duplicates,
  };
}

async function capture(language, theme, subdir) {
  console.log('Rendering', language, theme);
  const out = path.join(root, 'docs', 'img', subdir);
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ show: false, width: 1180, height: 780, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, partition: 'demo-' + language + theme } });
  const web = win.webContents;
  const failures = [];
  web.on('console-message', event => { if (event.level === 'error') failures.push(event.message); });
  const data = {
    catalogues: i18n.CATALOGUES, settings: { languages: i18n.LANGUAGES, language, resolvedLang: language,
      theme, resolvedTheme: theme, notificationsEnabled: true, sampleMinutes: 30, notifyBuildCacheGB: 20,
      notifyFreePercent: 15, notifyGrowthGB: 2, watchAI: true, recentRoots: [tree.path] },
    suggestions: insights.recommendations(ai, when), growth: { increases, compared: 16, limit: gb(2) },
    apps, leftovers, history, series, ai, scan: { items, drive, when, docker: { available: true, stats: { running: 4 } } },
    analysis: { ok: true, root: tree, dupCandidates: 6, stats: { files: tree.files, dirs: 3561, bytes: tree.size, ms: 1920 } },
    duplicates: { ok: true, groups, wasted: groups.reduce((n, g) => n + g.size, 0) },
  };
  await win.loadURL('about:blank');
  web.debugger.attach();
  await web.debugger.sendCommand('Page.enable');
  await web.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `(${demo})(${JSON.stringify(data)})` });
  const resize = height => web.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
    { width: 1180, height, deviceScaleFactor: 1.5, mobile: false });
  await resize(780);
  await win.loadFile(path.join(root, 'src', 'renderer', 'index.html'));
  console.log('Loaded renderer');
  const run = expr => web.executeJavaScript(expr);
  const shot = async (name, expr, selector) => {
    if (process.argv.includes('--analyze') && !['analyze','treemap','duplicates'].includes(name)) return;
    await run(expr);
    await wait(950);
    await run(`Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect.getComputedTiming().endTime))
      .map(a => a.finished.catch(() => {}))).then(() => true)`);
    if (failures.length) throw Error(failures.join('\n'));
    const visible = await run(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
    if (!visible) throw Error('Missing ' + selector + ' in ' + name);
    const { data: png } = await Promise.race([
      web.debugger.sendCommand('Page.captureScreenshot'),
      wait(6000).then(() => { throw Error('Timed out capturing ' + name); }),
    ]);
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(png, 'base64'));
    console.log(language, theme, name);
  };
  await shot('overview', "selectView('overview')", '#sources [data-source="ai"]');
  await shot('settings', "selectView('settings')", '#setLang');
  await shot('analyze', `selectView('analyze'); DWAnalyze.runScan(${JSON.stringify(tree.path)})`, 'path.sun-seg');
  if (theme === 'light') {
    await shot('progress', "selectView('overview'); $('btnRescan').click()", '#scanDialog[open]');
  } else {
    await shot('treemap', "$('mapTree').click()", 'rect.sun-seg');
    await shot('duplicates', "DWAnalyze.switchTab('dupes'); $('btnFindDupes').click()", '#anDupes .an-dup-group');
    await shot('windows', "selectView('windows')", '[data-id="win.update"]');
    await shot('docker', "selectView('docker')", '[data-id="vhdx:demo"]');
    await shot('confirm', `document.querySelector('[data-id="vhdx:demo"]').click(); $('btnClean').click()`, '#confirm');
    await shot('ai', "$('cNo').click(); selectView('ai'); $('aiSelect').click()", '#aiRows input:checked');
    await shot('suggestions', "document.querySelector('[data-ai-tab=suggestions]').click()", '[data-suggestion]');
    await shot('apps', "selectView('apps')", '#appForce');
    await shot('leftovers', "$('appRemove').click(); $('cYes').click()", '#appRecycle');
    await resize(1120);
    await shot('history', "selectView('history')", '#growthList .above');
    await resize(780);
    await shot('update', `selectView('overview'); paintUpdate({current:'2.1.0',latest:'2.2.0',newer:true,canInstall:true,phase:'available'})`, '#updateNow');
  }
  win.destroy();
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  if (!process.argv.includes('--light')) {
    await capture('zh-TW', 'dark', '');
    await capture('en', 'dark', 'en');
  }
  await capture('zh-TW', 'light', 'light');
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
