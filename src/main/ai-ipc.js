'use strict';
const { ipcMain, dialog } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { createInventory } = require('./ai');
const { recommendations } = require('./insights');

async function free(root) {
  try {
    const s = await fsp.statfs(root);
    return s.bavail * s.bsize;
  } catch { return null; }
}

module.exports = function registerAI({ settings, saveSettings, recordClean, window, profile, monitor }) {
  const roaming = profile ? path.join(profile, 'fixture','roaming') : process.env.APPDATA;
  const options = profile ? {
    home:path.join(profile,'fixture'), roaming, env:{}, inUse:async()=>false,
  } : {};
  const inventory = createInventory(options);
  // A background measurement must never replace the user's one-use cleanup batch.
  const observer = createInventory({ ...options, monitorOnly:true });
  let active, current, background, lastObserved=0;
  const getConfig = () => ({ projects:[], models:[], exclude:[], ignored:[], ...settings().ai });
  const send = msg => window()?.webContents.send('ai:progress',msg);

  const stopObservation = () => background?.abort();
  async function sampleAI() {
    if (!settings().watchAI || active || background || Date.now()-lastObserved < 30*60000) return;
    background=new AbortController();
    const { signal }=background;
    try {
      const { usage }=await observer.scan({ exclude:getConfig().exclude },signal);
      if (!signal.aborted) {
        lastObserved=Date.now();
        await monitor.record('ai',usage);
      }
    } finally { background=null; }
  }

  async function run(kind, fn) {
    if (active) return { error:'busy' };
    stopObservation();
    const controller=new AbortController();
    active={kind,controller};
    try { return await fn(controller.signal); }
    catch (e) {
      if (controller.signal.aborted) return { cancelled:true };
      return { error:e.message==='stale'?'stale':'failed' };
    } finally { active=null; }
  }

  ipcMain.handle('ai:scan', () => run('scan', async signal => {
    current=await inventory.scan(getConfig(),signal,send);
    current.suggestions=recommendations(current.items);
    lastObserved=Date.now();
    await monitor.record('ai',current.usage);
    current.observedAt=Date.now();
    return current;
  }));
  ipcMain.handle('ai:cancel', () => {
    if (active && active.kind!=='clean') active.controller.abort();
  });
  ipcMain.handle('ai:compare', (_,batch) => run('compare', signal=>inventory.duplicates(batch,signal,send)));
  ipcMain.handle('ai:clean', (_,batch,ids) => run('clean', async () => {
    const before=await free(roaming);
    const results=await inventory.clean(batch,ids,send);
    current=null;
    const after=await free(roaming);
    const removed=results.reduce((n,r)=>n+r.removed,0);
    const bytes=results.reduce((n,r)=>n+r.bytes,0);
    const delta=after===null || before===null ? null : after-before;
    // Free space is volume-wide. Concurrent writes can move it either way.
    await recordClean({ source:'ai', items:removed, freed:bytes, failed:results.filter(r=>!r.ok).length, deltas:delta===null?[]:[{drive:path.parse(roaming).root.slice(0,2),delta}] }).catch(()=>{});
    return { results, removed, bytes, delta, after };
  }));
  ipcMain.handle('ai:config', async (_,op,group,value) => {
    if (active) return {error:'busy'};
    const cfg=getConfig();
    if (!op) return cfg;
    if (op==='ignore') {
      const item=current?.items.find(i=>i.id===value && i.group==='projects');
      if (!item) return {error:'stale'};
      cfg.ignored.push({id:item.id,path:item.path});
    } else if (op==='remove' && ['projects','models','exclude','ignored'].includes(group)
        && Number.isInteger(value) && value>=0 && value<cfg[group].length) {
      cfg[group].splice(value,1);
    } else if (op==='pick' && ['projects','models','exclude'].includes(group)) {
      const result=await dialog.showOpenDialog(window(),{properties:['openDirectory']});
      if (result.canceled || !result.filePaths.length) return null;
      const p=result.filePaths[0];
      if (active) return { error:'busy' };
      if (!cfg[group].includes(p)) cfg[group].push(p);
    } else return {error:'failed'};
    stopObservation();
    inventory.invalidate();
    current=null;
    settings().ai=cfg;
    if (group==='exclude') await monitor.resetAI();
    await saveSettings();
    return cfg;
  });
  return { aiSnapshot:()=>current, protection:()=>inventory.protection(getConfig()), aiRunning:()=>!!active, sampleAI, stopObservation };
};
