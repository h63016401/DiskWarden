// Render the shipped UI with fictional fixtures, without starting the application,
// scanning a drive, loading a real profile or exposing any cleanup IPC.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import i18n from '../src/shared/i18n.js';
import winApps from '../src/main/windows-apps.js';
import appService from '../src/main/apps.js';
import storage from '../src/main/storage-watch.js';
import insights from '../src/main/insights.js';
import diagnostic from '../src/main/diagnostic.js';

const root = path.resolve(import.meta.dirname, '..');
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
// The 3.3.2–3.6.0 notes describe internal milestones shipped together in 3.7.0.
const previous=version==='3.7.0'?'3.3.1':fs.readdirSync(path.join(root,'.github/scripts/notes'))
  .filter(f=>/^v\d+\.\d+\.\d+\.md$/.test(f)).map(f=>f.slice(1,-3))
  .filter(v=>v.localeCompare(version,'en',{numeric:true})<0).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))[0];
const G = 2 ** 30;
const day = 86400000;
const when = new Date(2026, 11, 13, 10, 24).getTime();
const gb = n => Math.round(n * G);
const drive = { letter: 'C:', total: gb(952), free: gb(186) };
const item = (id, size, risk = 'safe', extra = {}) => ({
  id, group: id.startsWith('win.') ? 'windows' : id.split('.')[0], risk, size: gb(size),
  nameKey: 'item.' + id, detailKey: 'item.' + id + '.d', ...extra,
});
const items = [
  item('docker.buildcache', 8.2, 'safe', { detailVars: { n: 126, total: '12.6 GiB' } }),
  item('docker.image', 2.4, 'review', { nameKey: null, name: 'demo-api:build',
    detailVars: { id: 'afc2d8ed4053', created: '2026-11-28', shared: '814 MiB' } }),
  item('docker.volumes.orphan', 1.2, 'danger'), item('docker.containers.stopped', 0.33, 'review'),
  item('vhdx.dockerData', 13.4, 'safe', { id: 'vhdx:demo', needsAdmin: true,
    detailKey: 'item.vhdx.d', detailVars: { file: '92.8 GiB', used: '79.4 GiB' },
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
Object.assign(ai[6],{versionCount:3,sharedBytes:gb(7.4),versions:[
  {name:'registry.ollama.ai/library/atlas:14b',total:gb(19.6),common:gb(0)},
  {name:'registry.ollama.ai/library/atlas:8b',total:gb(9.2),common:gb(7.4)},
  {name:'registry.ollama.ai/library/atlas:latest',total:gb(8.1),common:gb(7.4)}
],downloads:{files:2,size:gb(3.1)},pendingFiles:[
  {path:ai[6].path+'\\blobs\\sha256-18fa-partial',size:gb(2.4),modified:when-12*day},
  {path:ai[6].path+'\\blobs\\sha256-ab81-partial',size:gb(0.7),modified:when-day}],
  usage:{groups:[[19.6,0],[1.8,1],[0.7,2],[7.4,1,2]].map(([size,...owners])=>({size:gb(size),owners,hidden:0,extra:[],files:1,samples:['blobs/sha256-4d83ab…98ce']}))}});
const increases = [
  ['Ollama', 'ai', 32.6, 8.4], ['docker.buildcache', 'docker', 12.6, 3.6],
  ['dev.npm', 'dev', 5.6, 1.5], ['win.temp.user', 'windows', 2.3, 0.46],
].map(([name, group, size, delta]) => ({
  name, group, size: gb(size), delta: gb(delta), from: when - day, at: when, alert: delta >= 2,
}));
const free = [245,240,237,232,251,247,239,233,228,221,218,214,210,230,228,223,220,219,212,209,205,202,195,206,205,200,191,194,188,186];
const series = {
  points: free.map((n, i) => ({ at: when - (free.length - 1 - i) * day, free: gb(n) })),
  growth: ['docker', 'dev', 'windows'].map((group, i) => ({ group, delta: gb([4.2, 1.3, -0.62][i]) })),
};
series.forecast=storage.forecast(series.points.map(p=>({...p,total:drive.total})),when);
const folders=['Projects','Downloads'].map((dir,i)=>({path:'C:\\Demo\\'+dir,size:gb(i?12.2:84.8),
  delta:gb(i?-1.2:7.4),at:when,since:when-7*day}));
const clouds=[{children:[{name:'Studio',local:gb(24)},{name:'Documents',local:gb(8)},{name:'Photos',local:gb(4)}],path:'C:\\Demo\\OneDrive',local:gb(24),pinned:gb(12),online:gb(60),size:gb(96)}];
const last = ['compact', 'ai', 'manual', 'auto'].map((source, i) => ({
  source, schema:2, items: [1, 2, 5, 7][i], at: when - [2, 6, 16, 25][i] * day, freed: gb([27, 3, 30, 21][i]),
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
  ['Telegram Desktop','Telegram FZ-LLC','6.4.1',1.78],
  ['Docker Desktop','Docker Inc.','4.52',1.63],
  ['Blender','Blender Foundation','5.0',1.52],
  ['Google Chrome','Google LLC','144.0',0.86],
  ['GitHub Desktop','GitHub, Inc.','3.5',0.51],
  ['OBS Studio','OBS Project','32.0',0.35],
  ['VLC media player','VideoLAN','3.0',0.23],
  ['Spotify','Spotify AB','1.2',0.12],
].map(([name,publisher,version,size],i)=>({
  id:String(i),name,publisher,version,running:i===1||i===3,size:gb(size),scope:'user',force:true,method:'exe',
  dir:`C:\\Users\\Demo\\AppData\\Local\\Programs\\${name}`,
}));
// Only the icons of these named examples may enter the fixture. Never
// publish a machine's actual names, paths, versions, sizes or inventory.
let demoIcons={};
async function exampleIcons() {
  const {read,icons,programs,user}=winApps.windowsApps();
  const rows=await read();
  const matches=apps.map(a=>rows.find(r=>r.name===a.name || r.name.startsWith(a.name+' ')));
  const service=appService.createApps({read:async()=>matches.filter(Boolean),icons,programs,user});
  const {items}=await service.list();
  const images=await service.icons();
  for (const app of apps) {
    const found=items.find(a=>a.name===matches[Number(app.id)]?.name);
    if (images[found?.id]) demoIcons[app.id]=images[found.id];
  }
  console.log(Object.keys(demoIcons).length,'sample icons');
}
const leftovers = [
  {kind:'roaming',dir:'C:\\Users\\Demo\\AppData\\Roaming\\Telegram Desktop',size:gb(.042),files:148,token:'r'},
  {kind:'local',dir:'C:\\Users\\Demo\\AppData\\Local\\Telegram Desktop',size:gb(.56),files:2150,token:'l'},
  {kind:'shared',dir:'C:\\ProgramData\\Telegram Desktop',locked:true},
];
const records=[
  [apps[0],'local',leftovers[1].dir,.56,'held'],
  [apps[2],'install',apps[2].dir,1.52,'held'],
  [apps[5],'roaming','C:\\Users\\Demo\\AppData\\Roaming\\obs-studio',.16,'restored'],
  [apps[6],'local','C:\\Users\\Demo\\AppData\\Local\\VLC media player',.091,'binned'],
].map(([a,kind,dir,size,status],i)=>({id:String(i),name:a.name,dir,kind,size:gb(size),files:[2150,1293,199,421][i],
  at:when-i*day*3,due:when+(14-i*3)*day,changed:i>1?when:undefined,status,registration:i===1}));

function demo(data) {
  const noop = () => {};
  let onStage;
  window.dw = {
    auditProfile:async()=>({status:'checked',files:9,snapshots:16,held:0,registration:0,errors:0}),
    diagnostic:async(action)=>action==='preview'?data.issue:null,
    clean:async()=>({results:[{id:'win.shadercache',ok:true,freed:3822520893},
      {id:'browser.chrome',ok:true,freed:333447168,noteVars:{changed:3,locked:2,skipped:5}}],
      freed:4155968061,deltas:[{drive:'C:',delta:4080218931}]}),
    onProgress: noop, onScanUpdate: noop, onNavigate: noop, onAnalyzeProgress: fn=>{window.sampleProgress=fn;},
    onDupProgress: noop, onAIProgress: noop, onScanStage: fn => { onStage = fn; return noop; },
    getCatalogues: async () => data.catalogues, getSettings: async () => data.settings,
    getSchedule: async () => ({ enabled: false }), updateStatus: async () => ({ current: data.version, phase: 'idle' }),
    installedApps: async () => ({ items:data.apps }),
    appIcons: async () => data.demoIcons,
    appOrphans: async () => ({items:[{...data.apps[0],removed:true,locations:3},
      {id:'portable',name:'Portable Studio',locations:1,uncertain:true,removed:true,publisher:''}]}),
    appScan: async () => ({installed:false,items:data.leftovers}),
    appLocks: async () => ({holders:[{name:'Preview',pid:4820}],checked:148,dir:data.leftovers[0].dir}),
    appRecovery: async () => ({days:14,records:data.records}),
    appUninstall: async () => ({ installed:false, items:data.leftovers }),
    reportPreview:async()=>overviewData.report(data.scan,{items:data.ai},data.series.points.map(p=>({...p,total:data.scan.drive.total})),data.history.last,data.scan.when),
    softwareUpdates:async()=>({status:'ready',items:[
      {name:'Git',id:'Git.Git',current:'2.51.0',available:'2.52.0'},
      {name:'Node.js LTS',id:'OpenJS.NodeJS.LTS',current:'22.18.0',available:'22.19.0'},
      {name:'Visual Studio Code',id:'Microsoft.VisualStudioCode',current:'1.103.0',available:'1.104.0'},
    ]}),
    storageWatch: async action=>action==='cloud'?data.clouds:data.folders, onFolders:noop,
    growth: async () => data.growth, onGrowth: noop,
    pendingBin:async()=>data.items.find(i=>i.id==='win.recyclebin').size,
    cleanHistory: async () => data.history, historySeries: async () => data.series,
    scan: async () => {
      if (onStage) { onStage('drive'); onStage('docker'); return new Promise(() => {}); }
      return data.scan;
    },
    aiScan: async () => ({ items: data.ai, errors: [], batch: 'demo', expires: Date.now()+1800000, suggestions: data.suggestions }),
    restartRisk: async () => ['demo-api'],
    analyzeCompare:async()=>data.analysis.diff,
    analyzePause:async value=>value,
    removeProjects:async(action,paths)=>{
      if(action==='cancel')return {};
      if(action!=='review')throw Error('The documentation fixture cannot delete files');
      const picked=data.analysis.projects.filter(p=>paths.includes(p.path));
      return {token:'example',items:picked.slice(0,2),skipped:picked.slice(2).map(p=>({path:p.path,reason:'changed'}))};
    },
    analyzeStart: async () => {
      if(window.previewBranches){
        const {root}=data.analysis;
        let files=0,bytes=0;
        for(const branch of root.children.slice(0,4)){
          files+=branch.files;bytes+=branch.size;
          window.sampleProgress({files,bytes,branch,current:root.children[4].path});
        }
        await new Promise(resolve=>{window.finishSample=resolve;});
        window.previewBranches=false;
      }
      return data.analysis;
    }, findDuplicates: async () => data.duplicates,
  };
}

async function capture(language, theme, subdir) {
  console.log('Rendering', language, theme);
  const out = path.join(root, 'docs', 'img', process.argv.includes('--beta')?'beta':'', subdir);
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ show: false, width: 1180, height: 780, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, partition: 'demo-' + language + theme } });
  const web = win.webContents;
  const failures = [];
  web.on('console-message', event => { if (event.level === 'error') failures.push(event.message); });
  const data = {
    issue:diagnostic.draft({operation:'cleanup',reason:'locked',selected:2,ids:['browser.chrome'],changed:3,locked:2,events:[{event:'scan.start',age:25},{event:'scan.done',age:18},{event:'cleanup.confirm',age:3},{event:'cleanup.partial',reason:'locked',age:0}]},version,language)
      .text.replace(/Windows [0-9.]+ x64/,'Windows 10.0.26100 x64'),
    version, catalogues: i18n.CATALOGUES, settings: { languages: i18n.LANGUAGES, language, resolvedLang: language,
      theme, resolvedTheme: theme, notificationsEnabled: true, sampleMinutes: 30, notifyBuildCacheGB: 20,
      dockerRetention:'week', notifyFreePercent: 15, notifyGrowthGB: 2, watchAI: true, recentRoots: [tree.path] },
    suggestions: insights.recommendations(ai, when), growth: { increases, compared: 16, limit: gb(2) },
    folders, clouds, apps, leftovers, records, demoIcons, history, series, ai, scan: { forecast:series.forecast, items, drive, when, docker: { available: true, stats: { running: 4 } } },
    analysis: { ok: true, root: tree,
      snapshots:[{id:'a',name:language==='en'?'Before build':'建置前',at:when-day*7},{id:'b',name:language==='en'?'After build':'建置後',at:when}],
      from:'a',to:'b',
      diff:{total:gb(11.1),prevAt:when-day*7,changes:tree.children.slice(0,4).map((c,i)=>{
        const delta=gb([7.3,-1.8,3.5,2.1][i]);
        return {...c,delta,status:'changed',prevSize:c.size-delta};
      })},projects:[
      ['Atlas','node','node_modules',4.7],['Notebooks','python','.venv',2.8],['Website','web','.next',1.5],['Viewer','rust','target',1.2]
    ].map(([name,kind,leaf,n],i)=>({path:path.win32.join(tree.path,name,leaf),project:path.win32.join(tree.path,name),kind,
      size:gb(n),files:[18420,8160,2160,3200][i],mtime:Date.now()-(42+i*14)*day})), dupCandidates: 6, stats: { files: tree.files, dirs: 3561, bytes: tree.size, ms: 1920 } },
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
    await wait(name==='overview'?730:330);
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
  if(process.argv.includes('--beta')){
    await shot('settings',"selectView('settings')",'#openPreview');
    await shot('compatibility', "$('auditProfile').click()", '#profileResults[open]');
    await run("$('profileResults').close()");
    await shot('overview',"selectView('overview')",'#sources');
    await run(`selectView('analyze'); DWAnalyze.runScan(${JSON.stringify(tree.path)})`);
    await shot('project-review',`DWAnalyze.switchTab('projects');
      [...document.querySelectorAll('#anProjects .chk')].slice(0,3).forEach(box=>box.click());
      $('btnProjRemove').click()`,'#confirm:not([hidden])');
    await run("$('cNo').click()");
    if(version==='4.0.0-beta.2')await shot('update',`selectView('overview'); paintUpdate({current:'4.0.0-beta.1',latest:'${version}',newer:true,canInstall:true,phase:'available'})`,'#updateNow');
    win.destroy();
    return;
  }
  const updateShot=()=>shot('update', `selectView('overview'); paintUpdate({current:'${previous}',latest:'${version}',newer:true,canInstall:true,phase:'available'})`, '#updateNow');
  if(process.argv.includes('--update-only')){
    await resize(780);
    await updateShot();
    win.destroy();
    return;
  }
  await shot('overview', "selectView('overview')", '#sources [data-source="ai"]');
  if (theme==='dark' && !process.argv.includes('--analyze')) {
    await shot('search', `$('searchOpen').click(); $('findInput').value='Docker'; $('findInput').dispatchEvent(new Event('input'))`, '#find-0');
    await shot('report', "$('finder').close(); $('reportOpen').click()", '#reportDialog[open]');
    await shot('preferences', "$('reportDialog').close(); $('preferencesOpen').click()", '#homeOptions[open]');
    await shot('advice', "$('homeOptions').close(); $('allAdvice').click()", '#adviceRows button');
    await run("$('adviceList').close()");
  }
  await shot('settings', "selectView('settings')", '#setLang');
  if(theme==='dark' && !process.argv.includes('--analyze')){
    await shot('compatibility', "$('auditProfile').click()", '#profileResults[open]');
    await run("$('profileResults').close()");
  }
  if(theme==='dark' && !process.argv.includes('--analyze')){
    await shot('branches', `selectView('analyze');window.previewBranches=true;window.sampleWalk=DWAnalyze.runScan(${JSON.stringify(tree.path)});
      $('anPause').click(); document.querySelector('#batchRows details').open=true;true`,'#batchRows details[open]');
    await run('window.finishSample();window.sampleWalk');
  }
  await shot('analyze', `selectView('analyze'); DWAnalyze.runScan(${JSON.stringify(tree.path)})`, 'path.sun-seg');
  if (theme === 'light') {
    await shot('progress', "selectView('overview'); $('btnRescan').click()", '#scanDialog[open]');
  } else {
    await shot('treemap', "$('mapTree').click()", 'rect.sun-seg');
    await shot('snapshots', "DWAnalyze.switchTab('changes')", '#anChanges .an-row');
    await shot('duplicates', "DWAnalyze.switchTab('dupes'); $('btnFindDupes').click()", '#anDupes .an-dup-group');
    await shot('projects',"DWAnalyze.switchTab('projects')", '#anProjects .an-row');
    await shot('developer',"selectView('dev'); $('checkSoftware').click()", '.software-row');
    await shot('windows', "selectView('windows')", '[data-id="win.update"]');
    await shot('measure',`window.savedDemoScan=state.scan;
      applyScan({...state.scan,items:[['win.shadercache',3.56],['win.temp.user',3.39],['browser.chrome',0.41],['win.werreports',0.21]]
        .map(([id,sz])=>({id,size:Math.round(sz*2**30),group:'windows',nameKey:'item.'+id,detailKey:id==='browser.chrome'?'item.browser.d':'item.'+id+'.d',
          fileReview:true,partial:id==='win.temp.user',risk:'safe'}))});
      document.querySelector('[data-id="win.shadercache"]').click();
      document.querySelector('[data-id="browser.chrome"]').click()`,'[data-measure]');
    await shot('cleanup-result',"$('btnClean').click(); $('cYes').click()", '#pReport');
    await shot('problem',"$('pReport').click()", '#issueDialog[open]');
    await run("$('issueClose').click();$('pClose').click();applyScan(window.savedDemoScan);true");
    await shot('docker', "selectView('docker')", '[data-id="vhdx:demo"]');
    await shot('preview', `document.querySelector('[data-id="docker.buildcache"]').click(); $('btnClean').click()`, '#confirm');
    await run(`$('cNo').click(); document.querySelector('[data-id="docker.buildcache"]').click();true`);
    await shot('confirm', `document.querySelector('[data-id="vhdx:demo"]').click(); $('btnClean').click()`, '#confirm');
    await shot('ai', "$('cNo').click(); selectView('ai'); $('aiSelect').click()", '#aiRows input:checked');
    await shot('suggestions', "document.querySelector('[data-ai-tab=suggestions]').click()", '[data-suggestion]');
    await resize(950);
    await shot('models', `document.querySelector('[data-ai-tab=models]').click(); document.querySelector('[data-item="6"]').click()`, '.model-version');
    await shot('simulate', `document.querySelector('[data-action=simulate]').click(); document.querySelector('[data-version="1"]').click();document.querySelector('#modelRefs summary').click()`,'#modelRefs details[open]');
    await shot('aiusage', "$('inspector').close(); $('aiUsage').click()", '.usage-table');
    await run("$('inspector').close()");
    await resize(780);
    await shot('apps', "selectView('apps')", '#appForce');
    await shot('leftovers', "$('appRemove').click(); $('cYes').click()", '#appRecycle');
    await shot('batch', `document.querySelector('[data-app-tab=batch]').click();
      for(const id of [2,5,6])document.querySelector('[data-app="'+id+'"]').click()`, '#batchStart');
    await shot('orphans', `document.querySelector('[data-app-tab=orphans]').click();
      setTimeout(()=>$('appScan').click(),60)`, '#appRecycle');
    await resize(954);
    await shot('locks', "document.querySelector('[data-locks]').click()", '.lock-list');
    await resize(780);
    await shot('recovery', "document.querySelector('[data-app-tab=recovery]').click()", '[data-restore]');
    await resize(1120);
    await shot('watch', "selectView('history'); setTimeout(()=>document.querySelector('[data-watch=cloud]').click(),50)", '.cloud-legend');
    await shot('cloudfolders', "document.querySelector('.cloud-list').open=true;document.querySelector('.cloud-list').scrollIntoView({block:'center'})",'.cloud-list[open]');
    await shot('history', "document.querySelector('.growth-panel').scrollIntoView()", '#growthList .above');
    await resize(780);
    await updateShot();
  }
  win.destroy();
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  if (!process.argv.includes('--light')) {
    if(!process.argv.includes('--beta'))await exampleIcons().catch(()=>console.log('Local sample icons unavailable'));
    await capture('zh-TW', 'dark', '');
    await capture('en', 'dark', 'en');
  }
  if(!process.argv.includes('--update-only') && !process.argv.includes('--beta')) await capture('zh-TW', 'light', 'light');
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
