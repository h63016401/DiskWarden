'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, Notification, shell, dialog, nativeTheme, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const {history:analysisHistory,volumeId}=require('./analysis-history');
const { execFile } = require('node:child_process');

const review=require('./review');
const {guardCopies}=require('./content-safety');
const scanner = require('./scanner');
const cleaner = require('./cleaner');
const analyzer = require('./analyzer');
const { bytes, expand } = require('./util');
const { LANGUAGES, resolveSystemLocale, translate, CATALOGUES } = require('../shared/i18n');

const IS_DEV = process.argv.includes('--dev');
const TEST_PROFILE = !app.isPackaged && process.env.DW_TEST_PROFILE;
const beta=/^4\.\d+\.\d+-beta\./.test(app.getVersion());
if (TEST_PROFILE) app.setPath('userData', TEST_PROFILE);
else if(beta) app.setPath('userData',path.join(app.getPath('appData'),'DiskWarden Beta'));
const ROOT = path.join(__dirname, '..', '..');
const USER_DIR = app.getPath('userData');
const APP_ICON = path.join(ROOT, 'assets', 'app-256.png');
const SETTINGS_FILE = path.join(USER_DIR, 'settings.json');
const HISTORY_FILE = path.join(USER_DIR, 'history.json');
const CLEANS_FILE = path.join(USER_DIR, 'cleans.json');
const SNAPSHOT_DIR = path.join(USER_DIR, 'snapshots');
const {forecast,measure,createTracker,cloudRoots}=require('./storage-watch');
const tracker=createTracker({file:path.join(USER_DIR,'folders.json')});
const clouds=cloudRoots(TEST_PROFILE?{}:process.env);
const { createUpdates } = require('./updates');
const { createMonitor, standardUsage, threshold } = require('./insights');

let win = null;
let tray = null;
let popup = null;
let quitting = false;
let lastScan = null;
let sampleTimer = null;

const DEFAULTS = {
  // 'system' follows the OS locale; an explicit code pins the language.
  language: 'system',
  // Same contract for appearance: 'system' | 'dark' | 'light'.
  theme: 'system',
  reduceMotion: false,
  autoLaunch: !beta,
  startMinimized: true,
  sampleMinutes: 30,
  homePriority:'largest',
  homeMinimum:0,
  dockerRetention: 'all',
  notifyBuildCacheGB: 20,
  notifyFreePercent: 15,
  notifyGrowthGB: 2,
  watchAI: true,
  notificationsEnabled: true,
  // Ask GitHub for the latest release once a day; a tray app nobody reopens
  // otherwise never learns there is a newer build.
  checkUpdates: true,
  // Folders analysed recently, newest first, for one-click re-analysis.
  recentRoots: [],
};

/** The language actually in use right now. */
function activeLang() {
  if (settings.language && settings.language !== 'system') return settings.language;
  return resolveSystemLocale(app.getLocale() || app.getSystemLocale?.() || 'en');
}

/** The theme actually in use right now — never the literal 'system', always
 *  the concrete 'dark' or 'light' the window should paint. */
function activeTheme() {
  if (settings.theme === 'dark' || settings.theme === 'light') return settings.theme;
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

/** Translate in the main process's current language. */
const t = (key, vars) => translate(activeLang(), key, vars);

// ------------------------------------------------------------- persistence --

function readJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { ...fallback };
  }
}
const {policy,updateManager}=require('./developer-tools');
let settings = readJson(SETTINGS_FILE, DEFAULTS);
settings.dockerRetention=policy(settings.dockerRetention);
settings.notifyGrowthGB = threshold(settings.notifyGrowthGB);
const monitor = createMonitor({
  file: path.join(USER_DIR, 'growth.json'),
  settings: () => settings,
  changed: report => {
    if (win && !win.isDestroyed()) win.webContents.send('growth:changed', report);
  },
  notify: alerts => {
    if (TEST_PROFILE || !Notification.isSupported()) return false;
    const top = alerts[0];
    const name = top.group === 'ai' ? top.name : t('item.' + top.name);
    const note = new Notification({
      title: t('growth.title'), icon: APP_ICON,
      body: t(alerts.length===1?'growth.single':'growth.notification', { name, size: bytes(top.delta), n: alerts.length }),
    });
    note.on('click', () => {
      showWindow();
      win?.webContents.send('navigate', { action:'history' });
    });
    note.show();
    return true;
  },
});

async function saveSettings() {
  await fsp.mkdir(USER_DIR, { recursive: true });
  await fsp.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
}

async function readHistory() {
  try {
    const j = JSON.parse(await fsp.readFile(HISTORY_FILE, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

/** How much free space changed over the last 7 days, from the samples we
 *  already collect. Returned with each scan so the UI can say whether the
 *  disk is filling up rather than just how full it is right now. */
async function freeSpaceTrend() {
  const h = await readHistory();
  if (h.length < 2) return null;
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const old = h.find((e) => e.at >= weekAgo) || h[0];
  const now = h[h.length - 1];
  if (!old || !now || old === now) return null;
  return {
    deltaBytes: Number(now.free) - Number(old.free),
    days: Math.max(1, Math.round((now.at - old.at) / 86400000)),
    samples: h.length,
  };
}

async function pushHistory(entry) {
  const h = await readHistory();
  h.push({ ...entry, at: Date.now() });
  // Keep ~90 days of half-hourly samples without unbounded growth.
  const trimmed = h.slice(-4500);
  await fsp.mkdir(USER_DIR, { recursive: true });
  await fsp.writeFile(HISTORY_FILE, JSON.stringify(trimmed), 'utf8');
  return trimmed;
}

// ------------------------------------------------------------ clean log --

// Every byte this app frees is recorded here, whichever path freed it: the
// cleanup dialog, compaction, the analyser's recycle-bin button, the weekly
// task. The settings page sums it so a tray app that mostly works unseen can
// show what it has actually done.
async function readCleans() {
  try {
    const j = JSON.parse(await fsp.readFile(CLEANS_FILE, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

async function recordClean({ source, freed, items, pending=0, deltas=[], failed=0, skipped=0, skippedFiles=0 }) {
  if (!(Number(freed) > 0) && !(Number(items) > 0)) return;
  const all = await readCleans();
  all.push({ schema:2, at:Date.now(),source,freed:Number(freed)||0,items:Number(items)||0,
    pending,deltas,failed,skipped,skippedFiles });
  await fsp.mkdir(USER_DIR, { recursive: true });
  await fsp.writeFile(CLEANS_FILE, JSON.stringify(all.slice(-2000)), 'utf8');
}

// -------------------------------------------------------------- snapshots --

// ---------------------------------------------------------------- updates --

let lastUpdateNotification;
let activeWrites = 0;
const updates = createUpdates({
  current: app.getVersion(),isolatedChannel:beta,
  installed: app.isPackaged && process.platform==='win32',
  isBusy: () => busy || !!analysisCancel || activeWrites>0 || aiRunning(),
  onStatus: info => {
    if (win && !win.isDestroyed()) win.webContents.send('update-available', info);
    if (TEST_PROFILE || info.phase!=='available' || lastUpdateNotification===info.latest ||
        (win?.isVisible() && !win.isMinimized()) || !settings.notificationsEnabled || !Notification.isSupported()) return;
    lastUpdateNotification=info.latest;
    const note = new Notification({title:'DiskWarden', icon:APP_ICON, body:t('update.pill',{v:info.latest})});
    note.on('click', showWindow);
    note.show();
  },
});

function registerFileAction(channel, action) {
  ipcMain.handle(channel, async (...args) => {
    activeWrites++;
    try { return await action(...args); }
    finally { activeWrites--; }
  });
}

// -------------------------------------------------------------------- tray --

// The tray has a separate pixel-aligned mark for each scale and capacity level.
const trayIconCache = new Map();

function trayIcon(freePercent) {
  const pct = Number.isFinite(freePercent) ? freePercent : 100;
  const level = pct < 7 ? 'crit-' : pct < 15 ? 'warn-' : '';
  if (!trayIconCache.has(level)) {
    const asset = size => path.join(ROOT, 'assets', `tray-${level}${size}.png`);
    let image = nativeImage.createFromPath(asset(16));
    if (image.isEmpty()) image = nativeImage.createFromPath(APP_ICON).resize({width:16, height:16});
    if (fs.existsSync(asset(32))) image.addRepresentation({scaleFactor:2, buffer:fs.readFileSync(asset(32))});
    trayIconCache.set(level, image);
  }
  return trayIconCache.get(level);
}

function buildTrayMenu() {
  const d = lastScan?.drive;
  const pct = d && d.total ? (d.free / d.total) * 100 : 100;
  const items = [
    {
      label: d
        ? t('tray.free', { letter: d.letter, size: bytes(d.free), pct: pct.toFixed(0) })
        : t('app.name'),
      enabled: false,
    },
    {
      label: lastScan
        ? t('tray.reclaimable', { size: bytes(lastScan.totals.reclaimable) })
        : t('tray.notScanned'),
      enabled: false,
    },
    { type: 'separator' },
    { label: t('tray.open'), click: () => showWindow() },
    {
      label: t('tray.rescan'),
      click: async () => {
        await doScan({ force: true });
        showWindow();
      },
    },
    {
      label: t('tray.quickClean'),
      click: async () => {
        showWindow();
        win?.webContents.send('navigate', { action: 'quick-clean' });
      },
    },
    { type: 'separator' },
    {
      label: t('tray.autoStart'),
      type: 'checkbox',
      checked: settings.autoLaunch,
      click: async (mi) => {
        settings.autoLaunch = mi.checked;
        applyAutoLaunch();
        await saveSettings();
      },
    },
    { type: 'separator' },
    {
      label: t('tray.quit'),
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ];
  return Menu.buildFromTemplate(items);
}

function panelState() {
  const d=lastScan?.drive;
  const pct=d && d.total ? Math.round(100*d.free/d.total) : 0;
  return {
    theme:activeTheme(),language:activeLang(),reduceMotion:settings.reduceMotion,
    free:d?t('tray.free',{letter:d.letter,size:bytes(d.free),pct}):t('tray.notScanned'),
    used:d ? 100-pct : 0,
    estimate:lastScan ? bytes(lastScan.totals.reclaimable) : '—',
    labels:Object.fromEntries(['tray.open','tray.rescan','summary.standard','ai.review','tray.quickClean','btn.done'].map(k=>[k,t(k)])),
  };
}

function showTrayPanel() {
  if (popup?.isVisible()) {popup.hide();return;}
  const {screen}=require('electron');
  const point=screen.getCursorScreenPoint();
  const area=screen.getDisplayNearestPoint(point).workArea;
  const width=354, height=324;
  const x=Math.max(area.x+8,Math.min(point.x-width/2,area.x+area.width-width-8));
  const y=point.y<area.y+area.height/2?area.y+8:area.y+area.height-height-8;
  if (!popup) {
    popup=new BrowserWindow({
      width,height,frame:false,resizable:false,show:false,skipTaskbar:true,alwaysOnTop:true,
      backgroundColor:activeTheme()==='light'?'#ffffff':'#151a22',
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:!!TEST_PROFILE,
        preload:path.join(__dirname,'..','preload','tray.js')},
    });
    popup.on('blur',()=>popup?.hide());
    popup.on('closed',()=>{ popup=null; });
    popup.once('ready-to-show',()=>{ if(!TEST_PROFILE) popup?.show(); });
    popup.loadFile(path.join(ROOT,'src','renderer','tray.html'));
  } else {
    popup.webContents.send('tray:state',panelState());
    if(!TEST_PROFILE) popup.show();
  }
  popup.setPosition(Math.round(x),Math.round(y));
}

ipcMain.handle('tray:read',e=>e.sender===popup?.webContents ? panelState():null);
ipcMain.on('tray:action',(e,action)=>{
  if (e.sender!==popup?.webContents) return;
  popup.hide();
  if (!['open','quick-clean','ai','rescan'].includes(action)) return;
  if (!TEST_PROFILE) showWindow();
  win?.webContents.send('navigate',{action});
});

function refreshTray() {
  popup?.webContents.send('tray:state',panelState());
  if (!tray) return;
  const d = lastScan?.drive;
  const pct = d && d.total ? (d.free / d.total) * 100 : 100;
  tray.setImage(trayIcon(pct));
  const tip = d
    ? `${t('app.name')} — ${t('tray.free', { letter: d.letter, size: bytes(d.free), pct: pct.toFixed(0) })}` +
      (lastScan ? `\n${t('tray.reclaimable', { size: bytes(lastScan.totals.reclaimable) })}` : '')
    : t('app.name');
  tray.setToolTip(tip);
  tray.setContextMenu(buildTrayMenu());
}

// ------------------------------------------------------------------ window --

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 940,
    minHeight: 620,
    show: false,
    // Matched to the active theme so the window does not flash the wrong
    // colour between opening and the first paint.
      backgroundColor: activeTheme() === 'light' ? '#f3f5f9' : '#0e1117',
    autoHideMenuBar: true,
    icon: APP_ICON,
    webPreferences: {
        backgroundThrottling: !TEST_PROFILE,
        offscreen: Boolean(TEST_PROFILE),
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  if (IS_DEV) win.webContents.openDevTools({ mode: 'detach' });

  win.on('show',()=>{
    if(sampling || lastScan?.summaryOnly) doScan().catch(()=>{});
  });
  win.on('close', (e) => {
    // Closing hides to tray; only the tray's Quit really exits.
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('ready-to-show', () => {
    if (!TEST_PROFILE && !(settings.startMinimized && app.getLoginItemSettings().wasOpenedAtLogin)) win.show();
  });
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function applyAutoLaunch() {
  if (TEST_PROFILE) return;
  if (process.platform !== 'win32') return;
  // In dev, process.execPath is node_modules/electron/dist/electron.exe. Registering
  // that as a login item makes Windows boot a bare Electron with no app path, which
  // shows the "To run a local app, execute the following..." default window. Never
  // write a Run key from an unpackaged run; only clear a stale one.
  if (!app.isPackaged) {
    if (app.getLoginItemSettings().openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: false });
    }
    return;
  }
  app.setLoginItemSettings({
    openAtLogin: Boolean(settings.autoLaunch),
    ...(beta?{name:'DiskWarden Beta'}:{}),
    path: process.execPath,
    args: settings.startMinimized ? ['--minimized'] : [],
  });
}

// ------------------------------------------------------------------- logic --

// A scan reads `docker system df`, which reports half-finished state while a
// prune is running. Serialise everything through this promise so the periodic
// sampler cannot interleave with a cleanup the user started — and so a caller
// that arrives mid-scan waits for that scan rather than getting null back.
let busy = false;
let inFlight = null;
let sampling=false;

async function doScan({ force = false,background=false } = {}) {
  if(inFlight){
    const current=await inFlight;
    return current?.summaryOnly && !background ? doScan({force}) : current;
  }
  if (busy && !force && lastScan) return lastScan;
  busy = true;
  sampling=background;
  inFlight = (async () => {
    try {
      const res = filterScan(await scanner.scanAll(stage=>{if(!background) win?.webContents.send('scan:stage',stage);},background));
      lastScan = res;
      refreshTray();
      await monitor.record('standard', standardUsage(res.items,res.docker?.stats));
      if (res.drive) {
        const sources=Object.fromEntries(overview.sources(res,null).filter(r=>r.id!=='ai').map(r=>[r.id,r.value]));
        const history=await pushHistory({ hostOnly:true,letter:res.drive.letter, free:res.drive.free, total:res.drive.total, reclaimable:res.totals.reclaimable, sources });
        res.forecast=forecast(history);
        res.trend = await freeSpaceTrend();
      }
      if (tracker.report().length) tracker.refresh().then(rows=>{
        if (win && !win.isDestroyed()) win.webContents.send('folders:changed',rows);
      }).catch(()=>{});
      if(!background) win?.webContents.send('scan-update', res);
      maybeNotify(res);
      return res;
    } finally {
      busy = false;
      sampling=false;
      inFlight = null;
    }
  })();
  return inFlight;
}

let lastNotifyKey = '';
function maybeNotify(res) {
  if (TEST_PROFILE) return;
  if (!settings.notificationsEnabled || !Notification.isSupported()) return;
  const d = res.drive;
  const pct = d && d.total ? (d.free / d.total) * 100 : 100;
  const cacheGB = (res.docker?.stats?.buildCache || 0) / 1024 ** 3;

  let title = null;
  let body = null;
  let key = '';

  if (pct < settings.notifyFreePercent) {
    key = `low:${Math.floor(pct)}`;
    title = t('notif.lowTitle');
    body = t('notif.lowBody', {
      letter: d.letter,
      free: bytes(d.free),
      pct: pct.toFixed(0),
      reclaim: bytes(res.totals.reclaimable),
    });
  } else if (cacheGB >= settings.notifyBuildCacheGB) {
    key = `cache:${Math.floor(cacheGB / 5)}`;
    title = t('notif.cacheTitle');
    body = t('notif.cacheBody', { size: bytes(res.docker.stats.buildCache) });
  }

  // Same condition should not nag on every sample.
  if (title && key !== lastNotifyKey) {
    lastNotifyKey = key;
    const n = new Notification({ title, body, icon: APP_ICON });
    n.on('click', () => showWindow());
    n.show();
  }
}

function startSampling() {
  clearInterval(sampleTimer);
  const ms = Math.max(5, Number(settings.sampleMinutes) || 30) * 60000;
  sampleTimer = setInterval(() => {
    if (!busy && !analysisCancel && !activeWrites) {
      doScan({background:!win?.isVisible()}).catch(() => {});
      sampleAI().catch(() => {});
    }
  }, ms);
}

// -------------------------------------------------------------------- ipc ---

const vaultParent=TEST_PROFILE||process.env.LOCALAPPDATA||USER_DIR;
const vault=path.join(vaultParent,beta?'DiskWarden-Beta-Recovery':'DiskWarden-Recovery');
const protectedStores=[
  path.join(vaultParent,'DiskWarden-Recovery'),path.join(vaultParent,'DiskWarden-Beta-Recovery'),
  ...['DiskWarden','DiskWarden Beta'].map(name=>path.join(TEST_PROFILE||app.getPath('appData'),name))
].map(p=>path.resolve(p).toLowerCase());
const { aiSnapshot, protection:aiProtection, aiRunning, sampleAI, stopObservation } = require('./ai-ipc')({
  settings:()=>settings, saveSettings, recordClean, window:()=>win, profile:TEST_PROFILE, monitor,
});
const software=updateManager({confirm:async item=>{
  const answer=await dialog.showMessageBox(win,{type:'question',title:'WinGet',message:t('devtools.install'),
    detail:item.name+'\n'+item.id+' · '+item.current+' → '+item.available+'\n\n'+t('devtools.warning'),
    defaultId:0,cancelId:0,buttons:[t('devtools.cancel'),t('devtools.install')]});
  return answer.response===1;
}});
registerFileAction('dev:updates',(event,id)=>{
  if (TEST_PROFILE || event.sender!==win?.webContents) return {status:'failed'};
  return software(id);
});
ipcMain.handle('growth:read', () => monitor.report());
function protection() {
  const ai=aiProtection();
  return (p,recursive=false)=>{
    const key=path.resolve(p).toLowerCase();
    return ai(p,recursive) || protectedStores.some(root=>key===root || key.startsWith(root+path.sep) ||
      (recursive && root.startsWith(key.endsWith(path.sep)?key:key+path.sep)));
  };
}
require('./apps-ipc')({window:()=>win,profile:TEST_PROFILE,protection,registerFileAction,vault});

function filterScan(scan) {
  const protectedPath=protection();
  const items=scan.items.filter(item=>{
    const target=scanner.WIN_TARGETS.find(t=>t.id===item.id);
    if (!target) return true;
    const dirs=target.dirs || (target.dir?[target.dir]:[]);
    return !dirs.some(p=>protectedPath(expand(p),true));
  });
  const reclaimable=overview.amounts(items).host;
  const safe=overview.amounts(items.filter(i=>i.risk==='safe')).host;
  return {...scan,items,totals:{reclaimable,safe}};
}
ipcMain.handle('scan', async () => doScan());

ipcMain.handle('restart-risk', async () => {
  try {
    return await scanner.containersWithoutRestartPolicy();
  } catch {
    return [];
  }
});

// Expanding one incomplete target keeps the original expiry time. Changing
// the revision invalidates any confirmation that is still on screen.
registerFileAction('scan:detail',async(_e,id,proof)=>{
  if(busy || activeWrites>1) return {reason:'busy'};
  const prior=lastScan;
  const invalid=review.invalidReason(prior,[id],proof,settings.dockerRetention);
  if(invalid) return {reason:invalid};
  const item=filterScan(prior).items.find(i=>i.id===id && i.partial);
  if(!item) return {reason:'scope'};
  const fresh=await review.measureDeep(scanner,id);
  if(busy || prior!==lastScan) return {reason:'replaced'};
  if(!fresh) return {reason:'unavailable'};
  if(fresh.partial) return {reason:['protected','unavailable'].includes(fresh.partialReason)?'unavailable':'limit'};
  const scan=filterScan({...prior,items:prior.items.map(i=>i===item?fresh:i),revision:(prior.revision||0)+1});
  if(!scan.items.includes(fresh)) return {reason:'protected'};
  lastScan=scan;
  refreshTray();
  return {scan};
});

async function validateReview(ids,proof,compact){
  if(TEST_PROFILE) return {stale:true,reason:'protected'};
  if(busy || activeWrites>1) return {stale:true,reason:'busy'};
  if(!Array.isArray(ids)) return {stale:true,reason:'scope'};
  const previous=lastScan;
  const verdict=await review.validate({previous,ids,proof,compact,retention:settings.dockerRetention,scanner,filter:filterScan,
    reason:()=>busy?'busy':lastScan!==previous?'replaced':
      ids.includes('docker.buildcache') && proof.retention!==settings.dockerRetention?'policy':null});
  if(verdict.stale)return verdict;
  if(lastScan!==previous||activeWrites>1||busy||!review.consume(previous)) return {stale:true,reason:'replaced'};
  return verdict;
}

registerFileAction('clean', async (_e, ids,proof) => {
  const validation=await validateReview(ids,proof,false);
  if(validation.stale) return validation;
  const {chosen,skipped}=validation;
  const unprivileged = chosen.filter((i) => !i.needsAdmin && !i.id.startsWith('vhdx:'));
  const elevated = chosen.filter((i) => i.needsAdmin && !i.id.startsWith('vhdx:'));

  const send = (p) => win?.webContents.send('progress', p);

  // Hold the lock for the whole operation so the sampler cannot read Docker
  // mid-prune and push a nonsense total into the UI.
  busy = true;
  let batch;
  const before=await review.volumes(chosen.flatMap(i=>i.paths||[i.path].filter(Boolean)));
  const elevatedResults = [];
  let elevatedFreed = 0;
  try {
    batch = await cleaner.runBatch(unprivileged, send,proof.retention);

    if (elevated.length) {
      send({ phase: 'log', key: 'clean.uacPrompt' });
      const r = await cleaner.runElevatedWindows(elevated.map((i) => i.id));
      if (r.ok) {
        for (const x of r.results) {
          elevatedFreed += Number(x.freed) || 0;
          elevatedResults.push({
            id: x.id,
            ok: x.ok,
            freed: Number(x.freed) || 0,
            noteKey: x.noteKey,
          });
        }
      } else {
        elevatedResults.push({ id: 'elevated', ok: false, freed: 0, noteKey: r.errorKey || 'clean.uacCancelled' });
      }
    }
  } finally {
    busy = false;
  }

  const freed = batch.freed + elevatedFreed;
  const deltas=await review.changes(before);
  const results=[...batch.results,...elevatedResults];
  await recordClean({source:'manual',freed,items:chosen.filter(i=>!results.some(r=>r.id===i.id&&r.skippedOnly)).length,deltas,
    failed:results.filter(x=>!x.ok).length,skipped:skipped.length+results.filter(x=>x.skippedOnly).length,
    skippedFiles:results.reduce((n,x)=>n+(x.noteVars?.skipped||0),0)}).catch(()=>{});
  const after = await doScan({ force: true }).catch(()=>null);
  return {
    freed,
    results,deltas,skipped,refreshFailed:!after,
    scan: after,
  };
});

registerFileAction('compact', async (_e,ids,proof) => {
  const validation=await validateReview(ids,proof,true);
  if(validation.stale) return validation;
  const {chosen}=validation;
  const paths=chosen.map(i=>i.path);
  const before=await review.volumes(paths);
  if (!paths.length) return { ok: false, errorKey: 'compact.noTargets' };

  const send = (p) => win?.webContents.send('progress', p);
  send({ phase: 'log', key: 'compact.stopping' });

  // Compaction is the longest thing this app does — measured at 255s for one
  // large VHDX, and five minutes end to end with the stop/restart around it.
  // A heartbeat keeps a visible clock running even while a single step is
  // working, so a slow step never looks like a frozen one.
  const startedAt = Date.now();
  let stepKey = 'compact.step.stopping-docker';
  let stepVars = {};
  let lastPct = null;
  const heartbeat = setInterval(() => {
    send({
      phase: 'compact-tick',
      key: stepKey,
      vars: stepVars,
      elapsed: Math.round((Date.now() - startedAt) / 1000),
      pct: lastPct,
    });
  }, 1000);

  busy = true;
  let r;
  try {
    r = await cleaner.compactVhdx(paths, {
      restartDocker: true,
      onStep: (s) => {
        // The elevated script speaks in step ids; translation stays here.
        const map = {
          'stopping-docker': 'compact.step.stopping-docker',
          'stopping-wsl': 'compact.step.stopping-wsl',
          'waiting-wsl': 'compact.step.waiting-wsl',
          'wsl-stopped': 'compact.step.wsl-stopped',
          compacting: 'compact.step.compacting',
          'compacting-diskpart': 'compact.step.compacting-diskpart',
          compacted: 'compact.step.compacted',
          'restarting-docker': 'compact.step.restarting-docker',
          done: 'compact.step.done',
        };
        stepKey = map[s.step] || 'compact.step.working';
        stepVars = { name: s.detail || '', i: s.i || 0, n: s.n || 0 };
        // A real percentage only exists while Optimize-VHD is running and
        // reporting one; -1 means "no measurement", never "0%".
        const pct = typeof s.pct === 'number' && s.pct >= 0 ? s.pct : null;
        if (pct !== null) stepVars.pct = pct;
        lastPct = pct;
        // A step that is not the compaction itself has no percentage; clear it
        // so the bar does not freeze at the last VHDX's value.
        if (s.step !== 'compacting') lastPct = null;
        // Percentages arrive every ~700ms. Sending each one to the log would
        // bury the actual events, so a measured percentage refreshes the live
        // line in place and only the step CHANGE gets a log entry.
        const isPct = pct !== null;
        send({
          phase: isPct ? 'compact-tick' : 'log',
          key: isPct ? 'compact.step.compactingPct' : stepKey,
          vars: stepVars,
          elapsed: Math.round((Date.now() - startedAt) / 1000),
          pct,
        });
      },
    });
  } finally {
    clearInterval(heartbeat);
    busy = false;
  }
  if (!r.ok) return { ok: false, errorKey: r.errorKey || 'clean.uacCancelled' };

  const freed = r.results.reduce((a, b) => a + (Number(b.saved) || 0), 0);
  const deltas=await review.changes(before);
  await recordClean({source:'compact',freed,items:r.results.length,deltas,failed:r.results.filter(x=>x.error).length}).catch(()=>{});
  send({ phase: 'log', key: 'compact.done', vars: { size: bytes(freed) } });

  // Give the engine and restart policies time before re-measuring. Count it
  // down rather than sitting silent for 25 seconds at the very end.
  const WAIT = 25;
  send({ phase: 'log', key: 'compact.waitingDocker', vars: { s: WAIT } });
  for (let left = WAIT; left > 0; left -= 1) {
    await new Promise((res) => setTimeout(res, 1000));
    send({ phase: 'compact-tick', key: 'compact.waitingDocker', vars: { s: left - 1 }, elapsed: null });
  }
  // The rescan right after a Docker restart is the slowest scan there is:
  // the engine is still loading containers and `docker system df` can block
  // for a minute. Without a message here the dialog freezes on "waiting… 0s",
  // which is exactly what a hang looks like.
  send({ phase: 'log', key: 'compact.rescanning' });
  const rescanTick = setInterval(() => {
    send({ phase: 'compact-tick', key: 'compact.rescanning', vars: {}, elapsed: null });
  }, 1000);
  let after;
  try {
    after = await doScan({ force: true });
  } finally {
    clearInterval(rescanTick);
  }
  return { ok: true, freed, deltas, results: r.results, scan: after };
});

ipcMain.handle('settings:get', () => ({
  ...settings,
  resolvedLang: activeLang(),
  languages: LANGUAGES,
  resolvedTheme: activeTheme(),
}));
ipcMain.handle('settings:set', async (_e, patch) => {
  const allowed = Object.fromEntries(Object.entries(patch || {}).filter(([k]) =>
    Object.hasOwn(DEFAULTS,k) && k!=='recentRoots' && typeof patch[k]===typeof DEFAULTS[k]));
  if (!['largest','ai','docker','windows','dev'].includes(allowed.homePriority)) delete allowed.homePriority;
  if (![0,100,1024].includes(allowed.homeMinimum)) delete allowed.homeMinimum;
  if (Object.hasOwn(allowed,'dockerRetention')) allowed.dockerRetention=policy(allowed.dockerRetention);
  settings = { ...settings, ...allowed };
  if (Object.hasOwn(allowed,'notifyGrowthGB')) settings.notifyGrowthGB=threshold(allowed.notifyGrowthGB);
  if (!settings.watchAI) stopObservation();
  await saveSettings();
  applyAutoLaunch();
  startSampling();
  // The tray menu is built once with translated labels, so a language change
  // has to rebuild it — otherwise the window switches and the tray does not.
  refreshTray();
  // Keep Electron's own chrome (native dialogs, scrollbars, form controls) on
  // the same theme as our CSS, or a light window gets dark native widgets.
  nativeTheme.themeSource = settings.theme === 'system' ? 'system' : settings.theme;
  return {
    ...settings,
    resolvedLang: activeLang(),
    languages: LANGUAGES,
    resolvedTheme: activeTheme(),
  };
});
ipcMain.handle('open-logs', () => shell.openPath(USER_DIR));

// Only launch the bundled reader. No renderer-supplied paths or options.
let previewProcess;
let auditing;
ipcMain.handle('profile:audit',async event=>{
  if(!beta || event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame)
    return {status:'blocked'};
  if(auditing)return auditing;
  const root=TEST_PROFILE?path.join(TEST_PROFILE,'legacy'):path.join(app.getPath('appData'),'DiskWarden');
  const store=path.join(vaultParent,'DiskWarden-Recovery');
  auditing=require('./profile-audit').audit(root,store,bytes=>require('electron').safeStorage.decryptString(bytes));
  try{return await auditing;}finally{auditing=null;}
});
ipcMain.handle('preview:open',async event=>{
  if(TEST_PROFILE || event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame) return 'blocked';
  if(previewProcess)return 'running';
  const directory=app.isPackaged?path.join(process.resourcesPath,'preview'):path.join(ROOT,'desktop','target','preview');
  const exe=path.join(directory,'diskwarden-preview.exe');
  try{
    if((await fsp.realpath(exe)).toLowerCase()!==exe.toLowerCase()||previewProcess)return 'blocked';
    const {spawn}=require('node:child_process');
    const child=spawn(exe,[],{cwd:directory,windowsHide:true,stdio:'ignore'});
    previewProcess=child;
    child.once('exit',()=>{if(previewProcess===child)previewProcess=null;});
    child.once('error',()=>{if(previewProcess===child)previewProcess=null;});
    child.unref();
    return await new Promise(resolve=>{
      const timer=setTimeout(()=>resolve('opened'),1200);
      const failed=()=>{clearTimeout(timer);resolve('blocked');};
      child.once('error',failed);child.once('exit',failed);
    });
  }catch{return 'blocked';}
});

const diagnostic=require('./diagnostic');
let previewedIssue;
ipcMain.handle('diagnostic',async(event,action,info)=>{
  if(event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame) return null;
  const issue=diagnostic.draft(info,app.getVersion(),activeLang());
  if(action==='preview'){
    previewedIssue={text:issue.text,url:issue.url,sender:event.sender};
    return issue.text;
  }
  const approved=previewedIssue;
  previewedIssue=null;
  if(action!=='open'||TEST_PROFILE||approved?.sender!==event.sender||approved.text!==issue.text) return false;
  await shell.openExternal(approved.url);
  return true;
});
// The renderer keeps its own copy so it can repaint on a language switch
// without a round-trip per string.
ipcMain.handle('i18n:catalogues', () => CATALOGUES);

// Read-only conveniences for the analyser's rows. Revealing a path opens
// Explorer on it and nothing else; neither of these can modify anything.
ipcMain.handle('shell:reveal', (_e, p) => {
  if (typeof p !== 'string' || !p) return false;
  shell.showItemInFolder(p);
  return true;
});
ipcMain.handle('clipboard:copy', (_e, s) => {
  clipboard.writeText(String(s ?? ''));
  return true;
});
ipcMain.handle('shell:openUrl', (_e, url) => {
  // Only the places this app itself links to.
  if (typeof url !== 'string' || !/^https:\/\/github\.com\//.test(url)) return false;
  shell.openExternal(url);
  return true;
});

// What is inside a VHDX, from the distro that owns it. The id must name a
// disk from the last scan, so the distro and mount point come from our own
// scanner, never from the renderer.
ipcMain.handle('vhdx:inside', async (_e, id) => {
  const item = lastScan?.items.find((i) => i.id === id && i.group === 'vhdx');
  if (!item || !item.inside) return { ok: false, errorKey: 'vhdx.inside.unavailable' };
  try {
    // Docker's disk keeps everything one level down (data/docker/…), so it
    // needs one more level than a distro root to reach the interesting dirs.
    const r = await scanner.vhdxInside(item.inside.distro, item.inside.mount, {
      depth: item.inside.mount === '/' ? 3 : 4,
    });
    return r.ok ? { ok: true, rows: r.rows, mount: r.mount, used: item.usedSize } : { ok: false, errorText: r.error };
  } catch (e) {
    return { ok: false, errorText: e.message };
  }
});

// Render only trusted, aggregate data from the main process. Saving writes
// the same snapshot that was previewed, even if a background scan finishes.
const overview=require('../shared/overview');
let lastReport;
ipcMain.handle('report:preview',async event=>{
  if (!lastScan || event.sender!==win?.webContents) return null;
  const data=overview.report(lastScan,aiSnapshot(),await readHistory(),await readCleans());
  const lang=activeLang();
  const body=overview.content(data,t,bytes,lang);
  const css=fs.readFileSync(path.join(__dirname,'../renderer/report.css'),'utf8');
  lastReport=`<!doctype html><html lang="${lang}"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
    <title>DiskWarden · ${t('home.snapshot')}</title><style>
    body{--ink:#17243a;--dim:#495c72;--line:#dce4ee;--teal:#00796d;--s2:#f3f6fb;
      font:16px "Segoe UI",sans-serif;max-width:800px;padding:36px;margin:auto;color:var(--ink)}
    ${css}</style><body><h1>DiskWarden</h1><main class="report-content">${body}</main></body></html>`;
  return data;
});
registerFileAction('report:save',async event=>{
  if (!lastReport || TEST_PROFILE || event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame) return false;
  const html=lastReport;
  const {canceled,filePath}=await dialog.showSaveDialog(win,{
    defaultPath:'DiskWarden-'+new Date().toISOString().slice(0,10)+'.html',filters:[{name:'HTML',extensions:['html']}]
  });
  if (canceled) return false;
  if (path.extname(filePath).toLowerCase()!=='.html') throw Error('extension');
  await fsp.writeFile(filePath,html,'utf8');
  return true;
});

// The clean log, summarised for the settings page.
ipcMain.handle('history:pending',async()=>{
  if (TEST_PROFILE) return 0;
  const item=await scanner.measureTarget(scanner.WIN_TARGETS.find(t=>t.id==='win.recyclebin'));
  return item?.size||0;
});
ipcMain.handle('history:cleans', async () => {
  const all = await readCleans();
  const cutoff = Date.now() - 30 * 86400000;
  const recent = all.filter((c) => c.at >= cutoff);
  return {
    total: all.reduce((a,b)=>a+overview.processed(b),0),
    runs: all.length,
    freed30: recent.reduce((a,b)=>a+overview.processed(b),0),
    runs30: recent.length,
    last: all.slice(-12).reverse(),
  };
});

ipcMain.handle('update:check', () => updates.check());
ipcMain.handle('update:status', () => updates.status());
ipcMain.handle('update:install', (event, expectedVersion) => {
  if (event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame) return updates.status();
  return updates.install(expectedVersion);
});

// ------------------------------------------------------------- analyser ---

// Analysis runs for minutes, so it is a job with a handle rather than a
// request/response: the renderer starts it, receives progress, and can cancel.
let analysisCancel = null;
let lastAnalysis = null;

ipcMain.handle('analyze:start', async (_e, { root, depth }) => {
  projectReview.cancel();
  if (analysisCancel) analysisCancel.cancel(); // supersede any running walk
  const cancel = new analyzer.Cancel();
  analysisCancel = cancel;

  const send = (p) => {
    if (cancel.cancelled || analysisCancel!==cancel || !win || win.isDestroyed()) return;
    win.webContents.send('analyze:progress', p);
  };

  try {
    root=path.resolve(root);
    const volume=await volumeId(root);
    if(cancel.cancelled) return {ok:false,cancelled:true};
    const res = await analyzer.analyze(root, {
      topFiles: 200,
      cancel,
      onProgress: send,
    });
    if (cancel.cancelled) return { ok: false, cancelled: true };

    const protectedPath=protection();
    if(await volumeId(root)!==volume || cancel.cancelled) return {ok:false,cancelled:true};
    for (const f of res.largest) f.protected=f.protected||!f.stamp || f.linked || protectedPath(f.path);
    for (const p of res.projects) p.protected||=protectedPath(p.path,true);
    res.removable=new Map(res.largest.filter(f=>!f.protected).map(f=>[f.path,f]));
    res.history=analysisHistory(SNAPSHOT_DIR,root,volume);
    let snapshots={};
    try {snapshots=await res.history.capture(res.root);}
    catch { /* Show a visible missing-history state without losing this scan. */ }
    if(cancel.cancelled) return {ok:false,cancelled:true};
    lastAnalysis=res;

    const recent = [root, ...(settings.recentRoots || []).filter((r) => r.toLowerCase() !== root.toLowerCase())].slice(0, 6);
    if (JSON.stringify(recent) !== JSON.stringify(settings.recentRoots)) {
      settings.recentRoots = recent;
      saveSettings().catch(() => {});
    }

    // The full tree stays here; the renderer gets the top `depth` levels and
    // asks for deeper subtrees as the user drills in (analyze:subtree).
    return {
      ok: true,
      root: analyzer.prune(res.root, depth ?? 4),
      largest: res.largest,
      extensions: res.extensions,
      projects: res.projects.map(({scope,stamp,...visible})=>visible),
      ...snapshots,
      recentRoots: settings.recentRoots,
      stats: res.stats,
      dupCandidates: res.sizeGroups.length,
    };
  } catch (e) {
    return { ok: false, errorText: e.message };
  } finally {
    if (analysisCancel === cancel) analysisCancel = null;
  }
});

// A deeper slice of the last analysis, for drilling past what analyze:start
// sent. Resolves only against the tree already in memory: no filesystem access
// happens here, so an arbitrary path can at most come back as "not found".
ipcMain.handle('analyze:subtree', (_e, { path: p, depth }) => {
  if (!lastAnalysis) return { ok: false };
  const node = analyzer.findNode(lastAnalysis.root, p);
  if (!node) return { ok: false };
  return { ok: true, node: analyzer.prune(node, depth ?? 4) };
});

ipcMain.handle('analyze:recall',async(_e,root)=>{
  if(analysisCancel || !settings.recentRoots?.includes(root)) return {ok:false};
  const store=analysisHistory(SNAPSHOT_DIR,root,await volumeId(root));
  const info=await store.recall();
  if(analysisCancel || !info.ok) return {ok:false};
  lastAnalysis={root:info.root,history:store,removable:new Map(),projects:[],sizeGroups:[]};
  return info;
});
ipcMain.handle('analyze:pause',(_e,value)=>{
  analysisCancel?.pause(value===true);
  return !!analysisCancel?.paused;
});
ipcMain.handle('analyze:compare',(_e,a,b,allocated)=>lastAnalysis?.history.compare(a,b,allocated===true));
ipcMain.handle('analyze:rename',(_e,id,name)=>lastAnalysis?.history.rename(id,name));
ipcMain.handle('analyze:cancel', () => {
  analysisCancel?.cancel();
  return { ok: true };
});

ipcMain.handle('analyze:drives', () => analyzer.listDrives());

// Down-sampled history for the trend chart. Sending 4500 raw samples to draw
// a 600px-wide sparkline would be ~4000 points the chart cannot resolve.
ipcMain.handle('storage:watch',async (event,action,index)=>{
  if (event.sender!==win?.webContents) throw Error('window');
  const folders=tracker.report();
  if (action==='add' && !TEST_PROFILE) {
    const pick=await dialog.showOpenDialog(win,{properties:['openDirectory']});
    if (!pick.canceled) return tracker.edit(pick.filePaths[0]);
  }
  if (action==='refresh') return tracker.refresh();
  if (action==='remove' && Number.isInteger(index) && folders[index]) return tracker.edit(folders[index].path,true);
  if (action==='cloud') return measure(clouds,true);
  if (action==='open' && Number.isInteger(index) && clouds[index]) {
    const dir=clouds[index];
    if (!(await fsp.lstat(dir)).isDirectory() || await shell.openPath(dir)) throw Error('folder');
    return;
  }
  return folders;
});

ipcMain.handle('history:series', async () => {
  const h = (await readHistory()).filter(p=>p.at >= Date.now()-30*86400000 && Number.isFinite(p.free));
  if (h.length < 2) return { points: [] };
  const MAX = 180;
  const step = Math.max(1, Math.ceil(h.length / MAX));
  const points = [];
  for (let i = 0; i < h.length; i += step) {
    points.push({ at: h[i].at, free: Number(h[i].free) || 0 });
  }
  const last = h[h.length - 1];
  if (points[points.length - 1]?.at !== last.at) {
    points.push({ at: last.at, free: Number(last.free) || 0 });
  }
  const measured=h.filter(p=>p.sources && p.hostOnly);
  const growth=measured.length<2 ? [] : ['docker','windows','dev'].map(group=>({
    group, delta:measured.at(-1).sources[group]-measured[0].sources[group]
  }));
  return { points, total: h.length, growth, forecast:forecast(h) };
});

ipcMain.handle('analyze:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
    title: t('an.pickTitle'),
  });
  return r.canceled ? null : r.filePaths[0];
});

// Duplicate detection reuses the size collisions from the last walk, so it
// never re-reads the tree.
ipcMain.handle('analyze:duplicates', async () => {
  if (!lastAnalysis) return { ok: false, errorText: 'no analysis' };
  const cancel = new analyzer.Cancel();
  analysisCancel = cancel;
  try {
    const analysis=lastAnalysis;
    const r = await analyzer.findDuplicates(analysis.sizeGroups, {
      cancel,
      onProgress: (p) => {
        if (win && !win.isDestroyed()) win.webContents.send('analyze:dupProgress', p);
      },
    });
    const protectedPath=protection();
    if(!cancel.cancelled && lastAnalysis===analysis) analysis.duplicates=r.groups;
    else return {ok:false,cancelled:true};
    for (const group of r.groups) {
      group.protected=group.paths.filter(p=>protectedPath(p));
      for (const p of group.paths.slice(1)) {
        if (!protectedPath(p) && !analysis.removable.has(p)) analysis.removable.set(p,{size:group.size});
      }
    }
    return { ok: true, ...r };
  } finally {
    if (analysisCancel === cancel) analysisCancel = null;
  }
});

// Deleting analysed files goes through the recycle bin, never a hard unlink:
// these are the user's own documents, not caches we know are disposable.
registerFileAction('analyze:trash', async (_e, paths) => {
  const done = [];
  if (activeWrites>1 || analysisCancel || !Array.isArray(paths) || !lastAnalysis) return {ok:false,results:[],freed:0};
  const analysis=lastAnalysis;
  const blocked=await guardCopies(analysis.duplicates||[],paths);
  const local=await require('./content-safety').readable(paths.filter(p=>analysis.removable.has(p)));
  const protectedPath=protection();
  let freed = 0;
  for (const p of Array.isArray(paths) ? paths : []) {
    try {
      const record=lastAnalysis?.removable.get(p);
      if (analysis!==lastAnalysis || !local.has(p) || blocked.has(p) || !record || protectedPath(p)) throw Error('Protected or unlisted file');
      const st = await fsp.lstat(p,{bigint:true});
      if (!st.isFile() || st.isSymbolicLink() || st.nlink!==1n || Number(st.size)!==record.size ||
          (record.stamp && analyzer.fileStamp(st)!==record.stamp) ||
          (await fsp.realpath(p)).toLowerCase()!==path.resolve(p).toLowerCase()) throw Error('File changed');
      await shell.trashItem(p);
      lastAnalysis.removable.delete(p);
      freed += Number(st.size);
      done.push({ path: p, ok: true });
    } catch (e) {
      done.push({ path: p, ok: false, note: e.message });
    }
  }
  await recordClean({ source: 'analyze', pending:freed, freed:0, items: done.filter((d) => d.ok).length }).catch(() => {});
  return { ok: true, freed, results: done };
});

const projectReview=require('./project-review').createReview({
  current:()=>analysisCancel||activeWrites>1?null:lastAnalysis,
  protectedPath:p=>protection()(p,true),
});
registerFileAction('analyze:removeProjects',async(event,action,value)=>{
  if(event.sender!==win?.webContents || event.senderFrame!==win.webContents.mainFrame) return {reason:'protected'};
  if(action==='cancel') {projectReview.cancel();return {};}
  if(action==='review') return projectReview.prepare(value);
  if(action!=='execute'||TEST_PROFILE) return {reason:'protected'};
  if(busy||analysisCancel||activeWrites>1) return {reason:'busy'};
  const analysis=lastAnalysis;
  const result=await projectReview.execute(value);
  if(result.results){
    const gone=new Set(result.results.filter(r=>r.ok).map(r=>r.path));
    if(analysis===lastAnalysis) analysis.projects=analysis.projects.filter(p=>!gone.has(p.path));
    await recordClean({source:'projects',freed:result.freed,items:result.results.length,
      failed:result.results.length-gone.size}).catch(()=>{});
  }
  return result;
});

// ------------------------------------------------------ scheduled clean ---

// Registered with Windows Task Scheduler rather than an in-app timer, because
// a weekly clean that only runs while the window happens to be open is not a
// schedule. --auto-clean makes the app run headless and exit.
const LEGACY_TASK='DiskWarden Weekly Clean';
const TASK_NAME=beta?'DiskWarden Beta Weekly Clean':LEGACY_TASK;
async function existingSchedule(){
  return beta && (await runSchtasks(['/Query','/TN',LEGACY_TASK])).ok;
}

function runSchtasks(args) {
  return new Promise((resolve) => {
    execFile('schtasks.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || err?.message || '') });
    });
  });
}

ipcMain.handle('schedule:get', async () => {
  const r = await runSchtasks(['/Query', '/TN', TASK_NAME]);
  return { enabled: r.ok };
});

ipcMain.handle('schedule:set', async (_e, enabled) => {
  if(TEST_PROFILE || !app.isPackaged)return {ok:false,enabled:false,detail:t('schedule.installed')};
  if(enabled && await existingSchedule())return {ok:false,enabled:false,detail:t('schedule.conflict')};
  if (!enabled) {
    const r = await runSchtasks(['/Delete', '/TN', TASK_NAME, '/F']);
    return { ok: r.ok || /cannot find/i.test(r.err), enabled: false };
  }
  const exe = app.getPath('exe');
  const r = await runSchtasks([
    '/Create', '/TN', TASK_NAME,
    '/TR', `"${exe}" --auto-clean`,
    '/SC', 'WEEKLY', '/D', 'SUN', '/ST', '03:00',
    '/F',
  ]);
  return { ok: r.ok, enabled: r.ok, detail: r.ok ? '' : r.err };
});

// ------------------------------------------------------------------- boot ---

// Headless mode for the scheduled task: clean the safe items, log, exit. No
// window, no tray, no single-instance fight with a copy already in the tray.
if (process.argv.includes('--auto-clean')) {
  app.whenReady().then(async () => {
    let summary = 'no items';
    try {
      // `settings` is already populated at module load, so there is nothing
      // to await here.
      if(TEST_PROFILE || !app.isPackaged || await existingSchedule()) throw Error('No eligible schedule or another version is scheduled');
      const scan = filterScan(await scanner.scanAll());
      const safe = scan.items.filter((i) => i.risk === 'safe' && !i.needsAdmin && !i.partial && i.group!=='vhdx');
      if (safe.length) {
        const retention=settings.dockerRetention;
        const plan=await review.validate({previous:scan,ids:safe.map(item=>item.id),proof:{when:scan.when,retention},
          compact:false,retention,scanner,filter:filterScan,reason:()=>null});
        if(plan.stale||!review.consume(scan)) throw Error('Scheduled review rejected');
        const r = await cleaner.runBatch(plan.chosen, () => {},retention);
        summary = `freed ${bytes(r.freed)} from ${plan.chosen.length} item(s)`;
        const drive=await scanner.scanDrive();
        if (drive?.total) await pushHistory({letter:drive.letter,total:drive.total,free:drive.free});
        const deltas=drive?.total && scan.drive?.total===drive.total && scan.drive.letter===drive.letter?
          [{drive:drive.letter,delta:drive.free-scan.drive.free}]:[];
        await recordClean({source:'auto',freed:r.freed,items:plan.chosen.length,skipped:plan.skipped.length,deltas,failed:r.failed.length});
      }
    } catch (e) {
      summary = `failed: ${e.message}`;
    }
    try {
      await fsp.appendFile(
        path.join(USER_DIR, 'auto-clean.log'),
        `${new Date().toISOString()}  ${summary}\n`
      );
    } catch { /* logging must never block exit */ }
    app.exit(0);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    // Set this before the window exists so the very first paint is already on
    // the right theme — otherwise a light-mode user gets a dark flash.
    nativeTheme.themeSource = settings.theme === 'system' ? 'system' : settings.theme;
    createWindow();

    // When following the OS, react to the user flipping Windows' own setting
    // while the app is open.
    nativeTheme.on('updated', () => {
      if (settings.theme !== 'system') return;
      win?.webContents.send('theme-changed', activeTheme());
    });

    if (TEST_PROFILE) {
      if (process.env.DW_TEST_TRAY==='1') showTrayPanel();
      return;
    }
    tray = new Tray(trayIcon(100));
    tray.setToolTip('DiskWarden');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', showTrayPanel);

    applyAutoLaunch();
    startSampling();

    if (process.argv.includes('--minimized') && settings.startMinimized) {
      win?.hide();
    }

    doScan().catch(() => {});

    // One check shortly after start, then daily while the app stays resident.
    // Delayed so it never competes with the first scan for the user's attention.
    const check = () => {
      if (settings.checkUpdates) updates.check().catch(() => {});
    };
    setTimeout(check, 20000);
    setInterval(check, 24 * 3600 * 1000);
  });

  app.on('window-all-closed', (e) => {
    // Stay resident in the tray.
    e?.preventDefault?.();
  });
  app.on('before-quit', () => {
    quitting = true;
  });
}
