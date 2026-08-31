'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, Notification, shell, dialog, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { execFile } = require('node:child_process');

const scanner = require('./scanner');
const cleaner = require('./cleaner');
const analyzer = require('./analyzer');
const { bytes } = require('./util');
const { LANGUAGES, resolveSystemLocale, translate, CATALOGUES } = require('../shared/i18n');

const IS_DEV = process.argv.includes('--dev');
const ROOT = path.join(__dirname, '..', '..');
const USER_DIR = app.getPath('userData');
const SETTINGS_FILE = path.join(USER_DIR, 'settings.json');
const HISTORY_FILE = path.join(USER_DIR, 'history.json');

let win = null;
let tray = null;
let quitting = false;
let lastScan = null;
let sampleTimer = null;

const DEFAULTS = {
  // 'system' follows the OS locale; an explicit code pins the language.
  language: 'system',
  // Same contract for appearance: 'system' | 'dark' | 'light'.
  theme: 'system',
  autoLaunch: true,
  startMinimized: true,
  sampleMinutes: 30,
  notifyBuildCacheGB: 20,
  notifyFreePercent: 15,
  notificationsEnabled: true,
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
let settings = readJson(SETTINGS_FILE, DEFAULTS);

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

// -------------------------------------------------------------------- tray --

/** Tray icon tinted by how much room is left: indigo -> amber -> red.
 *  Recolouring is done here rather than by shipping three PNGs so the tint
 *  always matches the thresholds in settings. Results are cached because the
 *  tray is refreshed on every scan. */
const trayIconCache = new Map();

function trayIcon(freePercent) {
  const pct = Number.isFinite(freePercent) ? freePercent : 100;
  const level = pct < 7 ? 'crit' : pct < 15 ? 'warn' : 'ok';
  if (trayIconCache.has(level)) return trayIconCache.get(level);

  const tint = { ok: [94, 106, 210], warn: [210, 153, 34], crit: [229, 83, 75] }[level];

  let img = nativeImage.createFromPath(path.join(ROOT, 'assets', 'tray-32.png'));
  if (img.isEmpty()) img = nativeImage.createFromPath(path.join(ROOT, 'build', 'icon-32.png'));

  try {
    // Repaint the indigo ring pixels; the white arrows and dark tile stay put.
    const size = img.getSize();
    const buf = img.toBitmap(); // BGRA
    for (let i = 0; i < buf.length; i += 4) {
      const b = buf[i];
      const g = buf[i + 1];
      const r = buf[i + 2];
      const a = buf[i + 3];
      if (a < 24) continue;
      // The ring is the only strongly blue-dominant region in the icon.
      if (b > r + 24 && b > 70) {
        const scale = b / 210;
        buf[i] = Math.min(255, Math.round(tint[2] * scale));
        buf[i + 1] = Math.min(255, Math.round(tint[1] * scale));
        buf[i + 2] = Math.min(255, Math.round(tint[0] * scale));
      }
    }
    img = nativeImage.createFromBitmap(buf, { width: size.width, height: size.height });
  } catch {
    // A failed tint must never cost us the tray icon itself.
  }

  const out = img.resize({ width: 16, height: 16 });
  trayIconCache.set(level, out);
  return out;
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

function refreshTray() {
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
    backgroundColor: activeTheme() === 'light' ? '#f4f5f9' : '#0b0c0f',
    autoHideMenuBar: true,
    icon: path.join(ROOT, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  if (IS_DEV) win.webContents.openDevTools({ mode: 'detach' });

  win.on('close', (e) => {
    // Closing hides to tray; only the tray's Quit really exits.
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('ready-to-show', () => {
    if (!(settings.startMinimized && app.getLoginItemSettings().wasOpenedAtLogin)) win.show();
  });
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function applyAutoLaunch() {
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

async function doScan({ force = false } = {}) {
  if (busy && !force) {
    // Join the running scan instead of returning lastScan, which is still
    // null during startup and would reach the renderer as a broken result.
    if (inFlight) return inFlight;
    if (lastScan) return lastScan;
  }
  busy = true;
  inFlight = (async () => {
    try {
      const res = await scanner.scanAll();
      lastScan = res;
      refreshTray();
      if (res.drive) {
        await pushHistory({ free: res.drive.free, total: res.drive.total, reclaimable: res.totals.reclaimable });
        res.trend = await freeSpaceTrend();
      }
      win?.webContents.send('scan-update', res);
      maybeNotify(res);
      return res;
    } finally {
      busy = false;
      inFlight = null;
    }
  })();
  return inFlight;
}

let lastNotifyKey = '';
function maybeNotify(res) {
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
    const n = new Notification({ title, body, icon: path.join(ROOT, 'build', 'icon-256.png') });
    n.on('click', () => showWindow());
    n.show();
  }
}

function startSampling() {
  clearInterval(sampleTimer);
  const ms = Math.max(5, Number(settings.sampleMinutes) || 30) * 60000;
  sampleTimer = setInterval(() => {
    doScan().catch(() => {});
  }, ms);
}

// -------------------------------------------------------------------- ipc ---

ipcMain.handle('scan', async () => doScan());

ipcMain.handle('restart-risk', async () => {
  try {
    return await scanner.containersWithoutRestartPolicy();
  } catch {
    return [];
  }
});

ipcMain.handle('clean', async (_e, ids) => {
  if (!lastScan) await doScan();
  const chosen = lastScan.items.filter((i) => ids.includes(i.id));

  const unprivileged = chosen.filter((i) => !i.needsAdmin && !i.id.startsWith('vhdx:'));
  const elevated = chosen.filter((i) => i.needsAdmin && !i.id.startsWith('vhdx:'));

  const send = (p) => win?.webContents.send('progress', p);

  // Hold the lock for the whole operation so the sampler cannot read Docker
  // mid-prune and push a nonsense total into the UI.
  busy = true;
  let batch;
  const elevatedResults = [];
  let elevatedFreed = 0;
  try {
    batch = await cleaner.runBatch(unprivileged, send);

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

  const after = await doScan({ force: true });
  return {
    freed: batch.freed + elevatedFreed,
    results: [...batch.results, ...elevatedResults],
    scan: after,
  };
});

ipcMain.handle('compact', async (_e, ids) => {
  if (!lastScan) await doScan();
  const paths = lastScan.items
    .filter((i) => ids.includes(i.id) && i.id.startsWith('vhdx:') && i.path)
    .map((i) => i.path);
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
  return { ok: true, freed, results: r.results, scan: after };
});

ipcMain.handle('settings:get', () => ({
  ...settings,
  resolvedLang: activeLang(),
  languages: LANGUAGES,
  resolvedTheme: activeTheme(),
}));
ipcMain.handle('settings:set', async (_e, patch) => {
  settings = { ...settings, ...patch };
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
// The renderer keeps its own copy so it can repaint on a language switch
// without a round-trip per string.
ipcMain.handle('i18n:catalogues', () => CATALOGUES);

// ------------------------------------------------------------- analyser ---

// Analysis runs for minutes, so it is a job with a handle rather than a
// request/response: the renderer starts it, receives progress, and can cancel.
let analysisCancel = null;
let lastAnalysis = null;

ipcMain.handle('analyze:start', async (_e, { root, depth }) => {
  if (analysisCancel) analysisCancel.cancel(); // supersede any running walk
  const cancel = new analyzer.Cancel();
  analysisCancel = cancel;

  const send = (p) => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('analyze:progress', p);
  };

  try {
    const res = await analyzer.analyze(root, {
      depth: depth ?? 4,
      topFiles: 200,
      cancel,
      onProgress: send,
    });
    if (cancel.cancelled) return { ok: false, cancelled: true };

    lastAnalysis = res;
    return {
      ok: true,
      root: res.root,
      largest: res.largest,
      stats: res.stats,
      dupCandidates: res.sizeGroups.length,
    };
  } catch (e) {
    return { ok: false, errorText: e.message };
  } finally {
    if (analysisCancel === cancel) analysisCancel = null;
  }
});

ipcMain.handle('analyze:cancel', () => {
  analysisCancel?.cancel();
  return { ok: true };
});

ipcMain.handle('analyze:drives', () => analyzer.listDrives());

// Down-sampled history for the trend chart. Sending 4500 raw samples to draw
// a 600px-wide sparkline would be ~4000 points the chart cannot resolve.
ipcMain.handle('history:series', async () => {
  const h = await readHistory();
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
  return { points, total: h.length };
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
    const r = await analyzer.findDuplicates(lastAnalysis.sizeGroups, {
      cancel,
      onProgress: (p) => {
        if (win && !win.isDestroyed()) win.webContents.send('analyze:dupProgress', p);
      },
    });
    return { ok: true, ...r };
  } finally {
    if (analysisCancel === cancel) analysisCancel = null;
  }
});

// Deleting analysed files goes through the recycle bin, never a hard unlink:
// these are the user's own documents, not caches we know are disposable.
ipcMain.handle('analyze:trash', async (_e, paths) => {
  const done = [];
  let freed = 0;
  for (const p of Array.isArray(paths) ? paths : []) {
    try {
      const st = await fsp.stat(p);
      await shell.trashItem(p);
      freed += st.size;
      done.push({ path: p, ok: true });
    } catch (e) {
      done.push({ path: p, ok: false, note: e.message });
    }
  }
  return { ok: true, freed, results: done };
});

// ------------------------------------------------------ scheduled clean ---

// Registered with Windows Task Scheduler rather than an in-app timer, because
// a weekly clean that only runs while the window happens to be open is not a
// schedule. --auto-clean makes the app run headless and exit.
const TASK_NAME = 'DiskWarden Weekly Clean';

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
      const scan = await scanner.scanAll();
      const safe = scan.items.filter((i) => i.risk === 'safe' && !i.needsAdmin);
      if (safe.length) {
        const r = await cleaner.runBatch(safe, () => {});
        summary = `freed ${bytes(r.freed)} from ${safe.length} item(s)`;
        // Same shape the sampler writes ({free, at}), so the trend line picks
        // an auto-clean up like any other sample.
        await pushHistory({ free: scan.drive?.free ?? 0, autoClean: r.freed });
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

    tray = new Tray(trayIcon(100));
    tray.setToolTip('DiskWarden');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => (win?.isVisible() ? win.hide() : showWindow()));

    applyAutoLaunch();
    startSampling();

    if (process.argv.includes('--minimized') && settings.startMinimized) {
      win?.hide();
    }

    doScan().catch(() => {});
  });

  app.on('window-all-closed', (e) => {
    // Stay resident in the tray.
    e?.preventDefault?.();
  });
  app.on('before-quit', () => {
    quitting = true;
  });
}
