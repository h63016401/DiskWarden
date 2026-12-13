'use strict';
const { ipcMain, shell, safeStorage, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createApps } = require('./apps');
const { windowsApps } = require('./windows-apps');

// Disposable profile. Never execute an uninstaller, access real registration
// or put fixture data in the user's Recycle Bin.
function fixtureApps(profile) {
  const root=path.join(profile,'fixture');
  const user=path.join(root,'Programs');
  const name='Sample Studio';
  const location=path.join(user,name);
  let rows=[{name,scope:'user',key:'sample',location,version:'1.0',publisher:'Example',
    command:`"${path.join(location,'Uninstall.exe')}"`,size:2048}];
  return {
    user,programs:[user],stores:{roaming:path.join(root,'roaming')},
    read:async()=>rows,active:async()=>[],holders:async files=>files[0]?.includes('Portable Demo')?[{pid:503,name:'Sample viewer'}]:[],
    icons:async items=>{
      const png=await fs.readFile(path.join(__dirname,'../../assets/app-256.png'));
      return Object.fromEntries(items.map(i=>[i.id,png.toString('base64')]));
    },
    trash:p=>fs.rename(p,path.join(root,'bin-'+path.basename(path.dirname(p)))),
    backup:async row=>[row],restore:async row=>{rows=[row];},forget:async()=>{rows=[];},
    launch:async()=>1602,settings:async()=>{},reveal:async()=>{},
  };
}

module.exports = function registerApps({window,profile,protection,registerFileAction,vault}) {
  let service, busy=false, stop=false, readingIcons=false;
  function valid(event) {
    const wc=window()?.webContents;
    return wc && event.sender===wc && event.senderFrame===wc.mainFrame;
  }
  ipcMain.handle('apps:stop',event=>{if (valid(event)) stop=true;});
  ipcMain.handle('apps:icons',async event=>{
    if (!valid(event) || !service || readingIcons) return {};
    readingIcons=true;
    try { return await service.icons(); }
    catch { return {}; }
    finally { readingIcons=false; }
  });
  for (const method of ['list','scan','uninstall','force','recycle','reveal','settings',
                        'orphans','queue','locks','recovery','recover']) {
    registerFileAction('apps:'+method, async(event,...args)=>{
      if (!valid(event)) return {error:'denied'};
      if (busy) return {error:'busy'};
      busy=true;
      try {
        service ??= createApps({ ...(profile ? fixtureApps(profile) : windowsApps(shell)), protection,vault,
          seal:s=>safeStorage.encryptString(s),open:b=>safeStorage.decryptString(b) });
        if (method==='orphans' && args[1]) {
          if (profile) return {cancelled:true};
          const pick=await dialog.showOpenDialog(window(),{properties:['openDirectory']});
          if (pick.canceled || !pick.filePaths[0]) return {cancelled:true};
          const name=path.basename(pick.filePaths[0]);
          return {...await service.orphans(name),query:name};
        }
        if (method==='queue') {
          stop=false;
          return await service.queue(args[0],progress=>{
            if (valid(event)) event.sender.send('apps:progress',progress);
          },()=>stop || !valid(event));
        }
        return await service[method](...args);
      } catch { return {error:'failed'}; }
      finally { busy=false; }
    });
  }
};
