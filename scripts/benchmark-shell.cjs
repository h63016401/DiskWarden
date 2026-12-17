'use strict';
// Test-only Electron comparison host for desktop/web. It renders the exact
// preview and invokes the same Rust engine with a fixed, synthetic folder.
if(process.type==='renderer'){
  const {contextBridge,ipcRenderer}=require('electron');
  // A channel object in the preview is only used for progress, not timing.
  contextBridge.exposeInMainWorld('benchInvoke',op=>ipcRenderer.invoke('bench',op));
}else{
  const {app,ipcMain,BrowserWindow,Tray}=require('electron');
  const path=require('node:path');
  const {walk}=require('../src/main/native-analysis');
  let win,tray;
  app.setPath('userData',process.env.DW_BENCH_PROFILE);
  app.whenReady().then(async()=>{
    const root=process.env.DW_BENCH_FIXTURE;
    tray=new Tray(path.resolve('assets/tray-16.png'));
    win=new BrowserWindow({width:1090,height:740,show:false,
      webPreferences:{preload:__filename,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    ipcMain.handle('bench',async(_event,op)=>{
      if(op==='initial')return {path:root};
      if(op==='ready')return true;
      if(op==='to_tray'){win.hide();return true;}
      if(op!=='start')throw Error('Benchmark is read only');
      const started=performance.now();
      const r=await walk(root,200,{cancelled:false});
      if(!r)throw Error('Missing engine');
      return {...r,ok:true,revision:1,stats:{bytes:r.root.size,files:r.root.files,dirs:r.dirs,ms:Math.round(performance.now()-started)}};
    });
    await win.loadFile(path.resolve('desktop/web/index.html'));
  });
}
