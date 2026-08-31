'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The renderer gets a narrow, named API — never ipcRenderer itself, and never
// anything that takes a raw filesystem path. Keep this list to what the UI
// actually calls; every extra entry is attack surface for no benefit.
contextBridge.exposeInMainWorld('dw', {
  scan: () => ipcRenderer.invoke('scan'),
  clean: (ids) => ipcRenderer.invoke('clean', ids),
  compact: (ids) => ipcRenderer.invoke('compact', ids),
  restartRisk: () => ipcRenderer.invoke('restart-risk'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getCatalogues: () => ipcRenderer.invoke('i18n:catalogues'),
  openLogFolder: () => ipcRenderer.invoke('open-logs'),

  // Disk analysis
  analyzeStart: (root, depth) => ipcRenderer.invoke('analyze:start', { root, depth }),
  analyzeCancel: () => ipcRenderer.invoke('analyze:cancel'),
  analyzeDrives: () => ipcRenderer.invoke('analyze:drives'),
  pickFolder: () => ipcRenderer.invoke('analyze:pickFolder'),
  findDuplicates: () => ipcRenderer.invoke('analyze:duplicates'),
  trashFiles: (paths) => ipcRenderer.invoke('analyze:trash', paths),
  historySeries: () => ipcRenderer.invoke('history:series'),
  getSchedule: () => ipcRenderer.invoke('schedule:get'),
  setSchedule: (on) => ipcRenderer.invoke('schedule:set', on),

  onAnalyzeProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('analyze:progress', h);
    return () => ipcRenderer.removeListener('analyze:progress', h);
  },
  onDupProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('analyze:dupProgress', h);
    return () => ipcRenderer.removeListener('analyze:dupProgress', h);
  },

  onProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
  },
  // Fires only while the theme setting is 'system': the OS flipped and the
  // window needs to follow.
  onThemeChanged: (cb) => {
    const h = (_e, t) => cb(t);
    ipcRenderer.on('theme-changed', h);
    return () => ipcRenderer.removeListener('theme-changed', h);
  },
  onScanUpdate: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('scan-update', h);
    return () => ipcRenderer.removeListener('scan-update', h);
  },
  onNavigate: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('navigate', h);
    return () => ipcRenderer.removeListener('navigate', h);
  },
});
