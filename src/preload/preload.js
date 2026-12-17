'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The renderer gets a narrow, named API — never ipcRenderer itself, and never
// anything that takes a raw filesystem path. Keep this list to what the UI
// actually calls; every extra entry is attack surface for no benefit.
contextBridge.exposeInMainWorld('dw', {
  auditProfile:()=>ipcRenderer.invoke('profile:audit'),
  openPreview:()=>ipcRenderer.invoke('preview:open'),
  scan: () => ipcRenderer.invoke('scan'),
  detailScan:(id,proof)=>ipcRenderer.invoke('scan:detail',id,proof),
  diagnostic:(action,info)=>ipcRenderer.invoke('diagnostic',action,info),
  installedApps: () => ipcRenderer.invoke('apps:list'),
  appIcons: () => ipcRenderer.invoke('apps:icons'),
  appOrphans: (name,pick) => ipcRenderer.invoke('apps:orphans',name,pick),
  appLocks: (id,token) => ipcRenderer.invoke('apps:locks',id,token),
  appBatch: ids => ipcRenderer.invoke('apps:queue',ids),
  appStop: () => ipcRenderer.invoke('apps:stop'),
  onAppProgress: cb => ipcRenderer.on('apps:progress',(_,info)=>cb(info)),
  appRecovery: days => ipcRenderer.invoke('apps:recovery',days),
  appRecover: (id,operation) => ipcRenderer.invoke('apps:recover',id,operation),
  appScan: id => ipcRenderer.invoke('apps:scan',id),
  appUninstall: id => ipcRenderer.invoke('apps:uninstall',id),
  appForce: (id,token) => ipcRenderer.invoke('apps:force',id,token),
  appRecycle: (id,tokens) => ipcRenderer.invoke('apps:recycle',id,tokens),
  appReveal: (id,token) => ipcRenderer.invoke('apps:reveal',id,token),
  appsSettings: () => ipcRenderer.invoke('apps:settings'),
  onScanStage: cb => {
    const h=(_,stage)=>cb(stage);
    ipcRenderer.on('scan:stage',h);
    return ()=>ipcRenderer.removeListener('scan:stage',h);
  },
  aiScan: () => ipcRenderer.invoke('ai:scan'),
  aiCancel: () => ipcRenderer.invoke('ai:cancel'),
  aiClean: (batch, ids) => ipcRenderer.invoke('ai:clean', batch, ids),
  aiCompare: (batch) => ipcRenderer.invoke('ai:compare', batch),
  aiConfig: (op, group, value) => ipcRenderer.invoke('ai:config', op, group, value),
  onAIProgress: (cb) => {
    const h = (_, msg) => cb(msg);
    ipcRenderer.on('ai:progress', h);
    return () => ipcRenderer.removeListener('ai:progress', h);
  },
  clean: (ids,review) => ipcRenderer.invoke('clean', ids,review),
  compact: (ids,review) => ipcRenderer.invoke('compact', ids,review),
  restartRisk: () => ipcRenderer.invoke('restart-risk'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getCatalogues: () => ipcRenderer.invoke('i18n:catalogues'),
  openLogFolder: () => ipcRenderer.invoke('open-logs'),

  // Disk analysis
  analyzeStart: (root, depth) => ipcRenderer.invoke('analyze:start', { root, depth }),
  analyzeSubtree: (path, depth) => ipcRenderer.invoke('analyze:subtree', { path, depth }),
  analyzeRecall: root=>ipcRenderer.invoke('analyze:recall',root),
  analyzePause: value=>ipcRenderer.invoke('analyze:pause',value),
  analyzeCompare: (a,b,allocated)=>ipcRenderer.invoke('analyze:compare',a,b,allocated),
  analyzeRename: (id,name)=>ipcRenderer.invoke('analyze:rename',id,name),
  analyzeCancel: () => ipcRenderer.invoke('analyze:cancel'),
  analyzeDrives: () => ipcRenderer.invoke('analyze:drives'),
  pickFolder: () => ipcRenderer.invoke('analyze:pickFolder'),
  findDuplicates: () => ipcRenderer.invoke('analyze:duplicates'),
  trashFiles: (paths) => ipcRenderer.invoke('analyze:trash', paths),
  removeProjects: (action,value) => ipcRenderer.invoke('analyze:removeProjects',action,value),
  revealPath: (p) => ipcRenderer.invoke('shell:reveal', p),
  copyText: (s) => ipcRenderer.invoke('clipboard:copy', s),
  openUrl: (url) => ipcRenderer.invoke('shell:openUrl', url),
  vhdxInside: (id) => ipcRenderer.invoke('vhdx:inside', id),
  reportPreview:()=>ipcRenderer.invoke('report:preview'),
  saveReport:()=>ipcRenderer.invoke('report:save'),
  softwareUpdates: id=>ipcRenderer.invoke('dev:updates',id),
  storageWatch: (action,index) => ipcRenderer.invoke('storage:watch',action,index),
  onFolders: (callback) => ipcRenderer.on('folders:changed',(_event,rows)=>callback(rows)),
  pendingBin:()=>ipcRenderer.invoke('history:pending'),
  historySeries: () => ipcRenderer.invoke('history:series'),
  growth: () => ipcRenderer.invoke('growth:read'),
  onGrowth: cb => {
    const handler = (_, value) => cb(value);
    ipcRenderer.on('growth:changed', handler);
    return () => ipcRenderer.removeListener('growth:changed', handler);
  },
  cleanHistory: () => ipcRenderer.invoke('history:cleans'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: version => ipcRenderer.invoke('update:install', version),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  getSchedule: () => ipcRenderer.invoke('schedule:get'),
  setSchedule: (on) => ipcRenderer.invoke('schedule:set', on),

  onUpdateAvailable: (cb) => {
    const h = (_e, info) => cb(info);
    ipcRenderer.on('update-available', h);
    return () => ipcRenderer.removeListener('update-available', h);
  },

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
