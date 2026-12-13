'use strict';
const { ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createApps } = require('./apps');
const { windowsApps } = require('./windows-apps');

// Offscreen desktop tests get a private, simulated inventory. No system
// uninstaller, registry writes, Explorer or real Recycle Bin in this profile.
function fixtureApps(profile) {
  const root=path.join(profile,'fixture');
  const user=path.join(root,'Programs');
  const name='Sample Studio';
  const location=path.join(user,name);
  let rows=[{name,scope:'user',key:'sample',location,version:'1.0',publisher:'Example',
    command:`"${path.join(location,'Uninstall.exe')}"`,size:2048}];
  return {
    user,programs:[user],stores:{roaming:path.join(root,'roaming')},
    read:async()=>rows,active:async()=>[],
    trash:p=>fs.rename(p,path.join(root,'bin-'+path.basename(path.dirname(p)))),
    forget:async()=>{rows=[];},
    launch:async()=>1602,settings:async()=>{},reveal:async()=>{},
  };
}

module.exports = function registerApps({window,profile,protection,registerFileAction}) {
  let service, busy=false;
  for (const method of ['list','scan','uninstall','force','recycle','reveal','settings']) {
    registerFileAction('apps:'+method, async(event,...args)=>{
      const wc=window()?.webContents;
      if (!wc || event.sender!==wc || event.senderFrame!==wc.mainFrame) return {error:'denied'};
      if (busy) return {error:'busy'};
      busy=true;
      try {
        service ??= createApps({ ...(profile ? fixtureApps(profile) : windowsApps(shell)), protection });
        return await service[method](...args);
      } catch { return {error:'failed'}; }
      finally { busy=false; }
    });
  }
};
