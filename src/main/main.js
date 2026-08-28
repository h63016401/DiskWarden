'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, Notification, shell, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const scanner = require('./scanner');
const cleaner = require('./cleaner');
const { bytes } = require('./util');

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
  autoLaunch: true,
  startMinimized: true,
  sampleMinutes: 30,
  notifyBuildCacheGB: 20,
  notifyFreePercent: 15,
  notificationsEnabled: true,
};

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

/** Tray icon tinted by how much room is left: indigo → amber → red. */
function trayIcon(state) {
  const file = path.join(ROOT, 'assets', 'tray-32.png');
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) {
    img = nativeImage.createFromPath(path.join(ROOT, 'build', 'icon-32.png'));
  }
  return img.resize({ width: 16, height: 16 });
}

function buildTrayMenu() {
  const d = lastScan?.drive;
  const items = [
    {
      label: d ? `${d.letter} 可用 ${bytes(d.free)} / ${bytes(d.total)}` : 'DiskWarden',
      enabled: false,
    },
    {
      label: lastScan ? `可回收 ${bytes(lastScan.totals.reclaimable)}` : '尚未掃描',
      enabled: false,
    },
    { type: 'separator' },
    { label: '開啟主視窗', click: () => showWindow() },
    {
      label: '立即重新掃描',
      click: async () => {
        await doScan();
        showWindow();
      },
    },
    {
      label: '快速清理（安全項目）',
      click: async () => {
        showWindow();
        win?.webContents.send('navigate', { action: 'quick-clean' });
      },
    },
    { type: 'separator' },
    {
      label: '開機時自動啟動',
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
      label: '結束 DiskWarden',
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
    ? `DiskWarden — ${d.letter} 可用 ${bytes(d.free)}（${pct.toFixed(0)}%）` +
      (lastScan ? `\n可回收 ${bytes(lastScan.totals.reclaimable)}` : '')
    : 'DiskWarden';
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
    backgroundColor: '#0b0c0f',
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
  app.setLoginItemSettings({
    openAtLogin: Boolean(settings.autoLaunch),
    path: process.execPath,
    args: settings.startMinimized ? ['--minimized'] : [],
  });
}

// ------------------------------------------------------------------- logic --

async function doScan() {
  const res = await scanner.scanAll();
  lastScan = res;
  refreshTray();
  win?.webContents.send('scan-update', res);
  if (res.drive) {
    await pushHistory({ free: res.drive.free, total: res.drive.total, reclaimable: res.totals.reclaimable });
  }
  maybeNotify(res);
  return res;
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
    title = '磁碟空間偏低';
    body = `${d.letter} 只剩 ${bytes(d.free)}（${pct.toFixed(0)}%），可回收 ${bytes(res.totals.reclaimable)}。`;
  } else if (cacheGB >= settings.notifyBuildCacheGB) {
    key = `cache:${Math.floor(cacheGB / 5)}`;
    title = 'Docker 建置快取偏大';
    body = `建置快取已達 ${bytes(res.docker.stats.buildCache)}，可安全清除。`;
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

  const batch = await cleaner.runBatch(unprivileged, send);
  let elevatedFreed = 0;
  const elevatedResults = [];

  if (elevated.length) {
    send({ phase: 'log', message: '需要系統管理員權限，請在 UAC 視窗按「是」…' });
    const r = await cleaner.runElevatedWindows(elevated.map((i) => i.id));
    if (r.ok) {
      for (const x of r.results) {
        elevatedFreed += Number(x.freed) || 0;
        elevatedResults.push({ id: x.id, name: elevated.find((e) => e.id === x.id)?.name || x.id, ok: x.ok, freed: Number(x.freed) || 0, note: x.note });
      }
    } else {
      elevatedResults.push({ id: 'elevated', name: '提權項目', ok: false, freed: 0, note: r.error });
    }
  }

  const after = await doScan();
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
  if (!paths.length) return { ok: false, error: '沒有可壓縮的虛擬磁碟' };

  const send = (p) => win?.webContents.send('progress', p);
  send({ phase: 'log', message: '正在關閉 Docker 與 WSL…（需要 UAC 授權）' });

  const r = await cleaner.compactVhdx(paths, { restartDocker: true });
  if (!r.ok) return { ok: false, error: r.error };

  const freed = r.results.reduce((a, b) => a + (Number(b.saved) || 0), 0);
  send({ phase: 'log', message: `壓縮完成，釋出 ${bytes(freed)}。等待 Docker 重新啟動…` });

  // Give the engine and restart policies time before re-measuring.
  await new Promise((res) => setTimeout(res, 25000));
  const after = await doScan();
  return { ok: true, freed, results: r.results, scan: after };
});

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', async (_e, patch) => {
  settings = { ...settings, ...patch };
  await saveSettings();
  applyAutoLaunch();
  startSampling();
  refreshTray();
  return settings;
});
ipcMain.handle('history:get', () => readHistory());
ipcMain.handle('open-logs', () => shell.openPath(USER_DIR));
ipcMain.handle('window:hide', () => win?.hide());
ipcMain.handle('window:action', (_e, a) => {
  if (!win) return;
  if (a === 'minimize') win.minimize();
  else if (a === 'maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (a === 'close') win.hide();
});

// ------------------------------------------------------------------- boot ---

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    createWindow();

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
