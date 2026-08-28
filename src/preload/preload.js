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

  onProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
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
