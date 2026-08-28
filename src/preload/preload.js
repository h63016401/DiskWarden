'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The renderer gets a narrow, named API — never ipcRenderer itself, and never
// anything that takes a raw filesystem path.
contextBridge.exposeInMainWorld('dw', {
  scan: () => ipcRenderer.invoke('scan'),
  clean: (ids) => ipcRenderer.invoke('clean', ids),
  compact: (ids) => ipcRenderer.invoke('compact', ids),
  restartRisk: () => ipcRenderer.invoke('restart-risk'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getHistory: () => ipcRenderer.invoke('history:get'),
  openLogFolder: () => ipcRenderer.invoke('open-logs'),
  minimizeToTray: () => ipcRenderer.invoke('window:hide'),
  windowAction: (a) => ipcRenderer.invoke('window:action', a),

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
